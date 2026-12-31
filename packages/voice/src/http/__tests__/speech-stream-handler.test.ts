import { getEventListeners } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TranscriptionStream, TranscriptionStreamRequest } from "../../contracts/speech-stream.js";
import { createSpeechStreamHttpHandler, type SpeechStreamHttpHandler, type SpeechStreamHttpLimits } from "../index.js";

const handlers: SpeechStreamHttpHandler[] = [];
beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => {
  for (const handler of handlers.splice(0)) handler.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function recognizer() {
  const streams: Array<TranscriptionStream & TranscriptionStreamRequest> = [];
  const openStream = vi.fn(async (request: TranscriptionStreamRequest) => {
    const stream = { ...request, write: vi.fn(), finish: vi.fn(async () => ({ text: "heard", elapsedMs: 1 })), cancel: vi.fn() };
    streams.push(stream);
    return stream as TranscriptionStream | undefined;
  });
  return { streams, openStream };
}

function build(limits: SpeechStreamHttpLimits = {}, port = recognizer(), authorize: () => boolean | Promise<boolean> = () => true) {
  const handler = createSpeechStreamHttpHandler({ port, authorize }, limits);
  handlers.push(handler);
  const post = (path: string, init: RequestInit = {}) => handler.handle(new Request(`http://host/speech/${path}`, { method: "POST", ...init }));
  const audio = (id: string, body: BodyInit | null = new Float32Array([0.5, -0.5]).buffer) => post(`audio?stream=${id}`, { body });
  async function open(init: RequestInit = {}) {
    const response = await post("start?sampleRate=16000", init);
    const reader = response.body!.getReader();
    const read = async () => {
      const { value, done } = await reader.read();
      return done ? undefined : JSON.parse(new TextDecoder().decode(value)) as { streamId?: string | null; partial?: string };
    };
    return { response, reader, read, id: (await read())!.streamId as string };
  }
  return { handler, port, post, audio, open };
}

const accepted = async (response: Response) => (await response.json() as { accepted: boolean }).accepted;

it("can not be built without an authorization check", () => {
  expect(() => createSpeechStreamHttpHandler({ port: recognizer() } as never)).toThrow("needs an authorization check");
});

it.each([
  ["refuses", () => false],
  ["throws", () => { throw new Error("no session"); }],
  ["answers with something other than true", () => "yes" as never],
])("opens nothing when the check %s", async (_name, authorize) => {
  const { post, port } = build({}, recognizer(), authorize);
  expect((await post("start?sampleRate=16000")).status).toBe(403);
  expect(port.openStream).not.toHaveBeenCalled();
});

it.each([
  ["an unknown action", "other", "POST", 404],
  ["another method", "start?sampleRate=16000", "GET", 405],
  ["a missing sample rate", "start", "POST", 400],
  ["a sample rate below the range", "start?sampleRate=7999", "POST", 400],
  ["a sample rate above the range", "start?sampleRate=192001", "POST", 400],
  ["a fractional sample rate", "start?sampleRate=16000.5", "POST", 400],
])("rejects %s", async (_name, path, method, status) => {
  const { post, port } = build();
  expect((await post(path, { method })).status).toBe(status);
  expect(port.openStream).not.toHaveBeenCalled();
});

it("carries audio to the recognizer, partial words back, and answers with the final text", async () => {
  const { open, audio, post, port } = build();
  const { id, read, response } = await open();
  expect(response.headers.get("content-type")).toBe("application/x-ndjson");
  port.streams[0]!.onPartial("hea");
  expect(await read()).toEqual({ partial: "hea" });
  expect(await accepted(await audio(id))).toBe(true);
  expect(port.streams[0]!.write).toHaveBeenCalledWith(new Float32Array([0.5, -0.5]));
  const finished = await post(`finish?stream=${id}`);
  expect(await finished.json()).toEqual({ text: "heard", elapsedMs: 1 });
  expect(await read()).toBeUndefined();
  expect(await accepted(await audio(id))).toBe(false);
  expect((await post(`finish?stream=${id}`)).status).toBe(409);
});

it("answers that there is no stream when the port can not stream or can not open one", async () => {
  const without = createSpeechStreamHttpHandler({ port: {}, authorize: () => true });
  const first = await without.handle(new Request("http://host/start?sampleRate=16000", { method: "POST" }));
  expect(await first.json()).toEqual({ streamId: null });
  for (const openStream of [async () => undefined, async () => { throw new Error("helper failed"); }]) {
    const { post } = build({}, { ...recognizer(), openStream: vi.fn(openStream) });
    expect(await (await post("start?sampleRate=16000")).json()).toEqual({ streamId: null });
  }
});

it("limits the open streams, and frees the place of a cancelled one", async () => {
  const { open, post, port } = build({ maxStreams: 1 });
  const { id } = await open();
  expect(await (await post("start?sampleRate=16000")).json()).toEqual({ streamId: null });
  expect((await post(`cancel?stream=${id}`)).status).toBe(204);
  expect(port.streams[0]!.cancel).toHaveBeenCalledOnce();
  expect((await open()).id).not.toBe(id);
});

it.each([
  ["no body", null, 400],
  ["an empty body", new ArrayBuffer(0), 400],
  ["a partial sample", new Uint8Array(3), 400],
  ["a sample that is not a number", new Float32Array([Number.NaN]).buffer, 400],
  ["more than one message holds", new Float32Array(65_537).buffer, 413],
])("drops the stream that sends %s", async (_name, body, status) => {
  const { open, audio, port } = build();
  const { id } = await open();
  expect((await audio(id, body as BodyInit | null)).status).toBe(status);
  expect(port.streams[0]!.cancel).toHaveBeenCalledOnce();
  expect(port.streams[0]!.write).not.toHaveBeenCalled();
});

it("drops a stream that goes over its sample limit", async () => {
  const { open, audio, port } = build({ maxSamples: 3 });
  const { id } = await open();
  expect(await accepted(await audio(id))).toBe(true);
  expect(await accepted(await audio(id))).toBe(false);
  expect(port.streams[0]!.write).toHaveBeenCalledOnce();
  expect(port.streams[0]!.cancel).toHaveBeenCalledOnce();
});

it("drops an idle stream, and ends one that outlives its duration however busy", async () => {
  vi.useFakeTimers();
  const { open, audio, port } = build({ idleTimeoutMs: 1_000, maxDurationMs: 2_500 });
  const idle = await open();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await idle.read()).toBeUndefined();
  expect(port.streams[0]!.cancel).toHaveBeenCalledOnce();
  const busy = await open();
  for (let step = 0; step < 2; step += 1) {
    await vi.advanceTimersByTimeAsync(900);
    expect(await accepted(await audio(busy.id))).toBe(true);
  }
  await vi.advanceTimersByTimeAsync(700);
  expect(await busy.read()).toBeUndefined();
  expect(port.streams[1]!.cancel).toHaveBeenCalledOnce();
});

it.each([
  ["the request is aborted", async (_reader: ReadableStreamDefaultReader, abort: AbortController) => abort.abort()],
  ["the response is cancelled", async (reader: ReadableStreamDefaultReader) => reader.cancel()],
])("releases the recognizer when the caller disconnects: %s", async (_name, disconnect) => {
  const { open, audio, port } = build();
  const abort = new AbortController();
  const { id, reader } = await open({ signal: abort.signal });
  await disconnect(reader, abort);
  expect(port.streams[0]!.cancel).toHaveBeenCalledOnce();
  expect(await accepted(await audio(id))).toBe(false);
  port.streams[0]!.onPartial("late");
});

it("cancels a recognizer that finished opening after the caller left", async () => {
  const abort = new AbortController();
  const cancel = vi.fn();
  const openStream = vi.fn(async () => { abort.abort(); return { write: vi.fn(), finish: vi.fn(), cancel }; });
  const { post } = build({}, { ...recognizer(), openStream });
  expect(await (await post("start?sampleRate=16000", { signal: abort.signal })).json()).toEqual({ streamId: null });
  expect(cancel).toHaveBeenCalledOnce();
  expect(await (await post("start?sampleRate=16000", { signal: abort.signal })).json()).toEqual({ streamId: null });
  expect(openStream).toHaveBeenCalledOnce();
});

it("reports a failed final recognition without its details, and releases the stream", async () => {
  const { open, post, port } = build();
  const { id } = await open();
  vi.mocked(port.streams[0]!.finish).mockRejectedValue(new Error("/private/path"));
  const response = await post(`finish?stream=${id}`);
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("/private/path");
  expect(port.streams[0]!.cancel).toHaveBeenCalledOnce();
});

it("stops queueing partial words for a reader that does not read them", async () => {
  const { open, port, post } = build();
  const { id, read } = await open();
  for (let word = 0; word < 100; word += 1) port.streams[0]!.onPartial(`word ${word}`);
  await post(`cancel?stream=${id}`);
  let lines = 0;
  while (await read()) lines += 1;
  expect(lines).toBeGreaterThan(0);
  expect(lines).toBeLessThan(30);
});

it("stops every stream when disposed", async () => {
  const { handler, open, port } = build();
  const first = await open();
  await open();
  handler.dispose();
  expect(await first.read()).toBeUndefined();
  expect(port.streams.map((stream) => vi.mocked(stream.cancel).mock.calls.length)).toEqual([1, 1]);
});

it("removes both disconnect listeners after finishing", async () => {
  const { handler } = build();
  const post = (path: string) => new Request(`http://host/speech/${path}`, { method: "POST" });
  const start = post("start?sampleRate=16000");
  const response = await handler.handle(start);
  const { value } = await response.body!.getReader().read();
  const { streamId } = JSON.parse(new TextDecoder().decode(value));
  const finish = post(`finish?stream=${streamId}`);
  expect((await handler.handle(finish)).ok).toBe(true);
  expect([start, finish].map(request => getEventListeners(request.signal, "abort").length)).toEqual([0, 0]);
});
