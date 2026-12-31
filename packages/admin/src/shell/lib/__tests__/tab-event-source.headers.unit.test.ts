import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { browserLikeFetch } from "@jini-ai/core/contracts/runtime/testing";

import { openTabEventSource } from "../tab-event-source.js";
import { createStreamActivity } from "../stream-activity.js";
import { fakeBrowserOrigin } from "./browser-stream.fakes.js";

/** @file The tab stream when given headers: what it sends, what it publishes, and when it tries again. */

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** The source under test, opened the way a host does: through the tab stream. */
function openSource({ url, headers }: { url: string; headers: Record<string, string> }, { fetch }: { fetch: typeof globalThis.fetch }) {
  return openTabEventSource({ url, headers }, { fetch, ports: fakeBrowserOrigin().tab().ports, activity: createStreamActivity({}) });
}

const sse = (text: string) => new Response(text, { headers: { "content-type": "text/event-stream" } });

function recording(answer: () => Response | Promise<Response>) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => { requests.push({ url: String(url), init: init! }); return answer(); };
  return { requests, fetch, sent: (at: number) => requests[at]!.init.headers as Record<string, string> };
}

it("sends the current headers on every attempt, keeps them out of the URL, and resumes the cursor", async () => {
  const { requests, fetch, sent } = recording(() => sse("id: 7\ndata: a\n\n"));
  const headers = { "x-proof": "one" };
  const source = openSource({ url: "/api/bridge", headers }, { fetch });
  await vi.advanceTimersByTimeAsync(0);
  headers["x-proof"] = "two";
  await vi.advanceTimersByTimeAsync(3_000);

  expect(requests.map((request) => request.url)).toEqual(["/api/bridge", "/api/bridge"]);
  expect(requests[0]!.init).toMatchObject({ credentials: "same-origin", redirect: "error", cache: "no-store" });
  expect(sent(0)).toEqual({ accept: "text/event-stream", "x-proof": "one" });
  expect(sent(1)).toEqual({ accept: "text/event-stream", "last-event-id": "7", "x-proof": "two" });
  source.close();
});

it("publishes open, message and parked frames with their fields, then an error when the stream ends", async () => {
  const { fetch } = recording(() => sse(": beat\n\nid: 3\ndata: a\n\nevent: parked\ndata: {}\n\nevent: other\ndata: x\n\nid: 4\n\ndata: unfinished"));
  const source = openSource({ url: "http://host.test/s", headers: {} }, { fetch });
  const seen: string[] = [];
  source.addEventListener("open", () => seen.push(`open:${source.readyState}`));
  for (const kind of ["message", "parked", "other"]) source.addEventListener(kind, (event) => {
    const message = event as MessageEvent<string>;
    seen.push(`${kind}:${message.data}:${message.lastEventId}:${message.origin}`);
  });
  source.addEventListener("error", () => seen.push(`error:${source.readyState}`));
  await vi.advanceTimersByTimeAsync(0);

  expect(seen).toEqual(["open:1", "message:a:3:http://host.test", "parked:{}:3:http://host.test", "error:0"]);
  source.close();
  expect(source.readyState).toBe(2);
});

it.each([401, 403, 404, 429])("stops after a %i answer", async (status) => {
  const { requests, fetch } = recording(() => new Response("no", { status }));
  const source = openSource({ url: "/s", headers: {} }, { fetch });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(requests).toHaveLength(1);
  expect(source.readyState).toBe(2);
});

it("backs off after server and network failures, and close cancels the pending retry", async () => {
  let failures = 0;
  const { requests, fetch } = recording(() => {
    if (failures++ === 0) return new Response("down", { status: 502 });
    throw new TypeError("offline");
  });
  const source = openSource({ url: "/s", headers: {} }, { fetch });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(requests).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(5_999);
  expect(requests).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(requests).toHaveLength(3);
  source.close();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(requests).toHaveLength(3);
});

it("does not report or retry once a listener closes it", async () => {
  const { requests, fetch } = recording(() => sse("data: a\n\ndata: b\n\n"));
  const source = openSource({ url: "/s", headers: {} }, { fetch });
  const seen: string[] = [];
  source.addEventListener("message", (event) => { seen.push((event as MessageEvent<string>).data); source.close(); });
  source.addEventListener("error", () => seen.push("error"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(seen).toEqual(["a"]);
  expect(requests).toHaveLength(1);
});

it.each(["its own default", "a host-passed"] as const)("opens the stream and delivers a message with %s browser fetch", async (source) => {
  const raw = browserLikeFetch({ globalObject: globalThis, respond: () => sse("data: hello\n\n") });
  vi.stubGlobal("fetch", raw);
  const stream = openTabEventSource(
    { url: "/api/bridge", headers: {} },
    { ...(source === "a host-passed" ? { fetch: raw } : {}), ports: fakeBrowserOrigin().tab().ports, activity: createStreamActivity({}) },
  );
  const seen: string[] = [];
  stream.addEventListener("open", () => seen.push("open"));
  stream.addEventListener("message", (event) => seen.push((event as MessageEvent<string>).data));
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toEqual(["open", "hello"]);
  stream.close();
  vi.unstubAllGlobals();
});
