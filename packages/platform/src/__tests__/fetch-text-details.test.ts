import { readFileSync } from "node:fs";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { fetchTextWithTimeout } from "../fetch-with-timeout.js";

/** Inject a response while retaining the live fetch timeout and reader cleanup. */
function readTimedText({ response, maxResponseBytes, strictUtf8, signal }: {
  response: Response; maxResponseBytes?: number; strictUtf8?: boolean; signal?: AbortSignal;
}): Promise<string> {
  return fetchTextWithTimeout({ url: "https://example.test", timeoutMs: 5000, ...(signal ? { init: { signal } } : {}) }, {
    fetch: async () => response, ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }),
    ...(strictUtf8 === undefined ? {} : { strictUtf8 }),
  }).then(({ text }) => text);
}

const encoder = new TextEncoder();
type Chunk = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Inject the response/reader contract through the timed fetch transport.
function fakeResponse({ chunks = [], read, cancel = async () => {}, releaseLock = () => {}, headers = {} }: {
  chunks?: Uint8Array[];
  read?: () => Promise<Chunk>;
  cancel?: (reason?: unknown) => Promise<void>;
  releaseLock?: () => void;
  headers?: Record<string, string>;
} = {}) {
  const queue: Chunk[] = chunks.map(value => ({ done: false, value }));
  const reader = {
    read: vi.fn(read ?? (async (): Promise<Chunk> => queue.shift() ?? { done: true, value: undefined })),
    cancel: vi.fn(cancel),
    releaseLock: vi.fn(releaseLock),
  };
  const getReader = vi.fn(() => reader);
  const text = vi.fn(async () => "unexpected fallback");
  const response = { body: { getReader }, text, headers: new Headers(headers) } as unknown as Response;
  return { response, reader, getReader, text };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("fetchTextWithTimeout streaming", () => {
  it.each([
    { chunks: ["ab"], cap: 3, text: "ab", reads: 2 },
    { chunks: ["a", "bc"], cap: 3, text: "abc", reads: 3 },
    { chunks: [], cap: 0, text: "", reads: 1 },
    { chunks: ["", ""], cap: 0, text: "", reads: 3 },
  ])("reads complete text for $chunks at cap $cap", async ({ chunks, cap, text, reads }) => {
    const fake = fakeResponse({ chunks: chunks.map(chunk => encoder.encode(chunk)) });
    await expect(readTimedText({ response: fake.response, maxResponseBytes: cap }))
      .resolves.toBe(text);
    expect(fake.reader.read).toHaveBeenCalledTimes(reads);
    expect(fake.reader.cancel).toHaveBeenCalledTimes(0);
    expect(fake.reader.releaseLock).toHaveBeenCalledTimes(1);
    expect(fake.text).not.toHaveBeenCalled();
  });

  it("handles a null body without acquiring a reader", async () => {
    await expect(readTimedText({ response: new Response(null), maxResponseBytes: 0 }))
      .resolves.toBe("");
  });

  it.each(["1", "9999"])("counts split UTF-8 bytes despite Content-Length %s", async length => {
    const fake = fakeResponse({ chunks: [Uint8Array.of(0xe2), Uint8Array.of(0x82, 0xac)], headers: { "content-length": length } });
    await expect(readTimedText({ response: fake.response, maxResponseBytes: 3, strictUtf8: true }))
      .resolves.toBe("€");
    expect(fake.reader.cancel).not.toHaveBeenCalled();
    expect(fake.reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it("rejects overflow before decoding", async () => {
    const fake = fakeResponse({ chunks: [encoder.encode("abc"), Uint8Array.of(0xff)] });
    const result = readTimedText({ response: fake.response, maxResponseBytes: 3, strictUtf8: true });
    // Vitest 3 compares an Error instance by class and own props; keep the RangeError and exact-message checks.
    await expect(result).rejects.toBeInstanceOf(RangeError);
    await expect(result).rejects.toThrow(expect.objectContaining({ message: "response exceeds the 3-byte limit" }));
    expect(fake.reader.cancel).toHaveBeenCalledWith(expect.any(RangeError));
    expect(fake.reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null])("validates cap %s before acquiring even an empty reader", async maxResponseBytes => {
    const fake = fakeResponse();
    // Deliberately include invalid JavaScript inputs that TypeScript consumers cannot supply.
    await expect(readTimedText({ response: fake.response, maxResponseBytes: maxResponseBytes as number })).rejects.toBeInstanceOf(RangeError);
    expect(fake.getReader).not.toHaveBeenCalled();
    expect(fake.text).not.toHaveBeenCalled();
  });

  it.each([
    { bytes: [0xff], cap: 1, text: "�" },
    { bytes: [0xe2, 0x82], cap: 2, text: "�" },
  ])("replacement decoding preserves text for $bytes at cap $cap", async ({ bytes, cap, text }) => {
    const fake = fakeResponse({ chunks: [Uint8Array.from(bytes)] });
    await expect(readTimedText({ response: fake.response, maxResponseBytes: cap }))
      .resolves.toBe(text);
  });

  it.each([
    { bytes: [0xff], cap: 1 },
    { bytes: [0xe2, 0x82], cap: 2 },
  ])("strict decoding rejects malformed/truncated UTF-8 $bytes at cap $cap", async ({ bytes, cap }) => {
    const fake = fakeResponse({ chunks: [Uint8Array.from(bytes)] });
    await expect(readTimedText({ response: fake.response, maxResponseBytes: cap, strictUtf8: true })).rejects.toBeInstanceOf(TypeError);
    expect(fake.reader.cancel).toHaveBeenCalledWith(expect.any(TypeError));
    expect(fake.reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it("waits for EOF after equality and removes each read's abort listener", async () => {
    const tail = deferred<Chunk>();
    const tailStarted = deferred<void>();
    const fake = fakeResponse({ read: vi.fn<() => Promise<Chunk>>()
      .mockResolvedValueOnce({ done: false, value: encoder.encode("abc") })
      .mockImplementationOnce(() => { tailStarted.resolve(); return tail.promise; }) });
    const controller = new AbortController();
    // Observe the scope signal directly so listener counts exclude AbortSignal.any internals.
    vi.spyOn(AbortSignal, "any").mockReturnValue(controller.signal);
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    let settled = false;
    const result = readTimedText({ response: fake.response, maxResponseBytes: 3, signal: controller.signal });
    void result.then(() => { settled = true; }, () => { settled = true; });
    await tailStarted.promise;
    expect(settled).toBe(false);
    expect(fake.reader.cancel).not.toHaveBeenCalled();
    tail.resolve({ done: true, value: undefined });
    await expect(result).resolves.toBe("abc");
    expect(add).toHaveBeenCalledTimes(2);
    expect(remove.mock.calls).toEqual(add.mock.calls.map(([event, listener]) => [event, listener]));
    expect(fake.reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it("preserves an already-aborted reason without consuming the body", async () => {
    const controller = new AbortController();
    const reason = { kind: "cancelled" };
    controller.abort(reason);
    const fake = fakeResponse();
    await expect(readTimedText({ response: fake.response, maxResponseBytes: 3, signal: controller.signal })).rejects.toBe(reason);
    expect(fake.getReader).not.toHaveBeenCalled();
    expect(fake.reader.read).not.toHaveBeenCalled();
  });

  it.each(["reject", "stall"] as const)("interrupts a stalled read even when cancellation will %s", async cleanup => {
    const pending = deferred<Chunk>();
    const started = deferred<void>();
    const reason = new Error("caller cancelled");
    const fake = fakeResponse({
      read: () => { started.resolve(); return pending.promise; },
      cancel: () => cleanup === "reject" ? Promise.reject(new Error("cancel failed")) : new Promise<void>(() => {}),
    });
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "any").mockReturnValue(controller.signal);
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const result = readTimedText({ response: fake.response, maxResponseBytes: 3, signal: controller.signal });
    const assertion = expect(result).rejects.toBe(reason);
    await started.promise;
    controller.abort(reason);
    await assertion;
    expect(fake.reader.cancel).toHaveBeenCalledWith(reason);
    expect(fake.reader.releaseLock).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    // The losing read may still fail later; its rejection must already be observed.
    pending.reject(new Error("late read failure"));
  });

  it("preserves a read failure despite both cleanup failures and removes the abort listener", async () => {
    const failure = new Error("read failed");
    const fake = fakeResponse({ read: async () => { throw failure; }, cancel: async () => { throw new Error("cancel failed"); }, releaseLock: () => { throw new Error("release failed"); } });
    const controller = new AbortController();
    // Observe the scope signal directly so listener counts exclude AbortSignal.any internals.
    vi.spyOn(AbortSignal, "any").mockReturnValue(controller.signal);
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    await expect(readTimedText({ response: fake.response, maxResponseBytes: 3, signal: controller.signal })).rejects.toBe(failure);
    expect(fake.reader.cancel).toHaveBeenCalledWith(failure);
    expect(fake.reader.releaseLock).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls).toEqual(add.mock.calls.map(([event, listener]) => [event, listener]));
  });

  it("keeps the browser-safe fetch subpath and timed text return contract", async () => {
    const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    expect(manifest.exports["./fetch-with-timeout"]).toEqual({ types: "./dist/fetch-with-timeout.d.ts", import: "./dist/fetch-with-timeout.js", default: "./dist/fetch-with-timeout.js" });
    const response = new Response("ok");
    const result = fetchTextWithTimeout({ url: "https://example.test", timeoutMs: 5000 }, { fetch: async () => response });
    expectTypeOf(result).toEqualTypeOf<Promise<{ response: Response; text: string }>>();
    await expect(result).resolves.toEqual({ response, text: "ok" });
  });
});
