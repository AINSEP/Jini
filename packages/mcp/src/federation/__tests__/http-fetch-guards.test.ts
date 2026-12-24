import { expect, it, vi } from "vitest";
import type { HttpFetchPort } from "@jini-ai/core/contracts/runtime";
import type { TextReadOptions } from "@jini-ai/core/net";
import { createFetchMcpHttpExchange } from "../adapter.http.js";
import { McpProtocolError } from "../mcp-protocol.js";

const request = { url: "https://example.test/mcp", method: "POST" as const, headers: { authorization: "Bearer example" } };

it.each([
  { text: '{"value":"€"}', contentType: "APPLICATION/JSON" },
  { text: 'data: {"value":"€"}\n\n', contentType: "TEXT/EVENT-STREAM" },
])("passes both read options and preserves $contentType metadata", async ({ text, contentType }) => {
  const response = new Response(text, { status: 201, headers: {
    "content-type": contentType, "mcp-session-id": "session", "www-authenticate": "Bearer",
  } });
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response);
  const readResponseText = vi.fn<HttpFetchPort['readResponseText']>(async ({ response: readable }) => {
    expect(readable.status).toBe(response.status);
    expect([...readable.headers]).toEqual([...response.headers]);
    return readable.text();
  });
  const maxResponseBytes = new TextEncoder().encode(text).byteLength;
  const exchange = createFetchMcpHttpExchange({ fetch }, { maxResponseBytes, strictUtf8: true, readResponseText });
  const controller = new AbortController();
  await expect(exchange.send(request, { body: "input", signal: controller.signal })).resolves.toEqual({
    status: 201, contentType: contentType.toLowerCase(), sessionId: "session", wwwAuthenticate: "Bearer", text,
  });
  expect(fetch).toHaveBeenCalledWith(request.url, { method: "POST", headers: request.headers, redirect: "error", body: "input", signal: controller.signal });
  const readable = readResponseText.mock.calls[0]?.[0].response;
  expect(readResponseText.mock.calls).toEqual([[{ response: readable, signal: controller.signal }, { maxResponseBytes, strictUtf8: true }]]);
  expect(response.bodyUsed).toBe(true);
});

it.each<TextReadOptions>([{ maxResponseBytes: 0 }, { maxResponseBytes: 1 }, { strictUtf8: true }, { maxResponseBytes: 0, strictUtf8: false }, { maxResponseBytes: 1, strictUtf8: true }])(
  "requires a reader synchronously for %j before fetching", optional => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const construct = () => createFetchMcpHttpExchange({ fetch }, optional);
    expect(construct).toThrow(McpProtocolError);
    expect(construct).toThrow(new McpProtocolError({ message: "mcp-federation: readResponseText is required when maxResponseBytes or strictUtf8 is set" }));
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each<TextReadOptions>([{ maxResponseBytes: 0 }, { strictUtf8: true }])("uses the injected reader for %j and preserves rejection identity", async optional => {
  const response = new Response("body");
  const failure = new Error("reader refused");
  const readResponseText = vi.fn<HttpFetchPort['readResponseText']>(async () => { throw failure; });
  const exchange = createFetchMcpHttpExchange({ fetch: async () => response }, { ...optional, readResponseText });
  await expect(exchange.send(request)).rejects.toBe(failure);
  expect(readResponseText.mock.calls).toEqual([[{ response }, optional]]);
});

it.each<TextReadOptions>([{}, { strictUtf8: false }])("cancels a body at the default byte budget for %j", async optional => {
  const chunk = new Uint8Array(1024 * 1024).fill(65);
  let chunks = 0;
  const cancel = vi.fn();
  const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream({
    pull(controller) {
      controller.enqueue(chunk);
      chunks += 1;
      if (chunks === 8) controller.close();
    },
    cancel,
  }, { highWaterMark: 0 }));
  await expect(createFetchMcpHttpExchange({ fetch }, optional).send(request))
    .rejects.toMatchObject({ code: "MCP_HTTP_RESPONSE_TOO_LARGE", message: expect.stringContaining("4194304 bytes") });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(chunks).toBeLessThan(8);
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const abortError = { message: "Stopped waiting for the server: the request was aborted", code: "MCP_HTTP_REQUEST_ABORTED" };

it.each([false, true])("cancels a stalled body reader (guarded: %s)", async guarded => {
  const controller = new AbortController();
  const reading = deferred();
  const cancel = vi.fn();
  const response = new Response(new ReadableStream<Uint8Array>({
    pull() {
      reading.resolve();
      return new Promise<void>(() => {});
    },
    cancel,
  }, { highWaterMark: 0 }));
  const readResponseText: HttpFetchPort["readResponseText"] = ({ response }) => response.text();
  const exchange = createFetchMcpHttpExchange({ fetch: async () => response },
    guarded ? { strictUtf8: true, readResponseText } : {});
  const result = exchange.send(request, { signal: controller.signal });
  const rejected = expect(result).rejects.toMatchObject(abortError);
  await reading.promise;
  controller.abort();
  await rejected;
  await expect(result).rejects.toBeInstanceOf(McpProtocolError);
  expect(cancel.mock.calls).toEqual([[controller.signal.reason]]);
});

it("reports a typed abort before headers arrive", async () => {
  const controller = new AbortController();
  const started = deferred();
  const fetch: typeof globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    started.resolve();
  });
  const result = createFetchMcpHttpExchange({ fetch }).send(request, { signal: controller.signal });
  const rejected = expect(result).rejects.toMatchObject(abortError);
  await started.promise;
  controller.abort();
  await rejected;
  await expect(result).rejects.toBeInstanceOf(McpProtocolError);
});

it("does not cancel a body after a completed exchange", async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(new TextEncoder().encode("complete"));
      stream.close();
    },
    cancel,
  });
  const exchange = createFetchMcpHttpExchange({ fetch: async () => new Response(body) });
  await expect(exchange.send(request, { signal: controller.signal })).resolves.toMatchObject({ text: "complete" });
  controller.abort();
  expect(cancel).not.toHaveBeenCalled();
  expect(body.locked).toBe(false);
});

it("passes the abort signal to the injected reader and normalizes its rejection", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled");
  let started!: () => void;
  const readStarted = new Promise<void>(resolve => { started = resolve; });
  const exchange = createFetchMcpHttpExchange({ fetch: async () => new Response("body") }, {
    maxResponseBytes: 8,
    readResponseText: async ({ signal }) => {
      started();
      if (!signal) throw new Error("missing reader signal");
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    },
  });
  const result = exchange.send(request, { signal: controller.signal });
  const pending = expect(result).rejects.toMatchObject(abortError);
  await readStarted;
  controller.abort(reason);
  await pending;
  await expect(result).rejects.toBeInstanceOf(McpProtocolError);
});
