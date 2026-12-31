import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TranscriptionStream, TranscriptionStreamRequest } from "../../contracts/speech-stream.js";
import { createSpeechStreamHttpHandler } from "../../http/index.js";
import { createHttpSpeechStreamOpener } from "../http-speech-stream.js";
import { startLiveWords } from "../live-words.js";

beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

/** The page's `fetch`, delivered straight to the server handler. */
function connect({ authorized = true, openFails = false } = {}) {
  const written: Float32Array[] = [];
  let partial!: (text: string) => void;
  const cancel = vi.fn();
  const openStream = vi.fn(async ({ onPartial }: TranscriptionStreamRequest): Promise<TranscriptionStream | undefined> => {
    partial = onPartial;
    return openFails ? undefined : { write: (samples) => { written.push(samples); }, finish: async () => ({ text: "final words", elapsedMs: 1 }), cancel };
  });
  const handler = createSpeechStreamHttpHandler({ port: { openStream }, authorize: (request) => authorized && request.headers.get("x-host") === "yes" });
  const requests: Request[] = [];
  const send = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return handler.handle(request);
  });
  const open = createHttpSpeechStreamOpener({ url: "http://host/speech/", fetch: send }, { headers: () => ({ "x-host": "yes" }) });
  return { open, send, requests, written, cancel, say: (text: string) => partial(text), handler };
}

const actions = (requests: Request[]) => requests.map((request) => new URL(request.url).pathname.split("/").pop());

it("streams exactly the captured samples, delivers partial words and returns the final text", async () => {
  const { open, requests, written, say } = connect();
  const onPartial = vi.fn();
  const stream = (await open({ sampleRate: 16_000, onPartial }))!;
  say("final");
  await vi.waitFor(() => expect(onPartial).toHaveBeenCalledWith("final"));
  const captured = new Float32Array([9, 0.25, -0.25, 9]);
  stream.write(captured.subarray(1, 3));
  await expect(stream.finish()).resolves.toEqual({ text: "final words", elapsedMs: 1 });
  say("after the end");
  expect(written).toEqual([new Float32Array([0.25, -0.25])]);
  expect(actions(requests)).toEqual(["start", "audio", "finish"]);
  expect(onPartial).toHaveBeenCalledOnce();
});

it("releases the recognizer when cancelled", async () => {
  const { open, requests, cancel } = connect();
  const stream = (await open({ sampleRate: 16_000, onPartial: vi.fn() }))!;
  stream.cancel();
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(requests[0]!.signal.aborted).toBe(true));
  expect(actions(requests)).toEqual(["start", "cancel"]);
});

it("releases the recognizer by disconnecting when the cancel request can not be sent", async () => {
  const { open, send, cancel } = connect();
  const stream = (await open({ sampleRate: 16_000, onPartial: vi.fn() }))!;
  send.mockRejectedValueOnce(new TypeError("offline"));
  stream.cancel();
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
});

it.each([
  ["the request is not allowed", { authorized: false }],
  ["the recognizer can not open", { openFails: true }],
])("has no stream when %s", async (_name, setup) => {
  const { open } = connect(setup);
  await expect(open({ sampleRate: 16_000, onPartial: vi.fn() })).resolves.toBeUndefined();
});

it.each([
  ["the network fails", async (): Promise<Response> => { throw new TypeError("offline"); }],
  ["the response has no body", async () => new Response(null)],
  ["the response is not the protocol", async () => new Response("<html>")],
  ["the response is empty", async () => new Response("")],
])("has no stream when %s", async (_name, send) => {
  const open = createHttpSpeechStreamOpener({ url: "http://host/speech", fetch: send });
  await expect(open({ sampleRate: 16_000, onPartial: vi.fn() })).resolves.toBeUndefined();
});

it("fails the stream once the server has dropped it, so the recording is transcribed instead", async () => {
  const { open, handler } = connect();
  const stream = (await open({ sampleRate: 16_000, onPartial: vi.fn() }))!;
  handler.dispose();
  stream.write(new Float32Array([0.1]));
  await expect(stream.finish()).rejects.toThrow("Live speech recognition stopped.");
});

it("rejects when the final request is refused", async () => {
  const { open, handler } = connect();
  const stream = (await open({ sampleRate: 16_000, onPartial: vi.fn() }))!;
  handler.dispose();
  await expect(stream.finish()).rejects.toThrow("HTTP 409");
});

it("works as the live words of a recording", async () => {
  const { open, written } = connect();
  const live = startLiveWords({ open, sampleRate: 16_000, onWords: vi.fn() });
  live.write(new Float32Array([0.5]));
  await vi.waitFor(() => expect(written).toHaveLength(1));
  await expect(live.finish()).resolves.toEqual({ text: "final words", elapsedMs: 1 });
});

it("releases an open body when the first line names no stream", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"streamId":null}\n')); },
    cancel,
  });
  const open = createHttpSpeechStreamOpener({ url: "http://host/speech", fetch: async () => new Response(body) });
  expect(await open({ sampleRate: 16000, onPartial: vi.fn() })).toBeUndefined();
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});
