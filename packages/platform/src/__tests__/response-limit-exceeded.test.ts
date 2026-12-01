import { describe, expect, it, vi } from "vitest";
import { ResponseLimitExceededError, fetchTextWithTimeout } from "../fetch-with-timeout.js";

/** Exercise body guards through the production timeout scope with an injected response. */
function readTimedText(
  { response }: { response: Response },
  options: import("@jini-ai/core/net").TextReadOptions = {},
): Promise<string> {
  return fetchTextWithTimeout({ url: "https://example.test", timeoutMs: 5000 }, { ...options, fetch: async () => response })
    .then(({ text }) => text);
}

describe("response limit errors", () => {
  it.each([0, 3])("identifies overflow at a %s-byte cap in the timed reader", async limitBytes => {
    const text = "€x";
    const error = await readTimedText({ response: new Response(text) }, { maxResponseBytes: limitBytes }).catch(error => error);
    expect(error).toBeInstanceOf(ResponseLimitExceededError);
    expect(error).toBeInstanceOf(RangeError);
    expect(error.name).toBe("ResponseLimitExceededError");
    expect(error.limitBytes).toBe(limitBytes);
    expect(error.message).toBe(`response exceeds the ${limitBytes}-byte limit`);
  });

  it("keeps invalid configuration distinct from observed response overflow", async () => {
    const response = new Response("ok");
    const error = await readTimedText({ response }, { maxResponseBytes: -1 }).catch(error => error);
    expect(error).toBeInstanceOf(RangeError);
    expect(error).not.toBeInstanceOf(ResponseLimitExceededError);
    expect(response.bodyUsed).toBe(false);
  });

  it("passes the typed overflow to cleanup and preserves it when cancellation fails", async () => {
    const cancel = vi.fn(() => { throw new Error("cancel failed"); });
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(Uint8Array.of(0xe2)); controller.enqueue(Uint8Array.of(0x82, 0xac)); },
      cancel,
    });
    const error = await readTimedText({ response: new Response(body) }, { maxResponseBytes: 2, strictUtf8: true })
      .catch(error => error);
    expect(error).toBeInstanceOf(ResponseLimitExceededError);
    expect(error.limitBytes).toBe(2);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith(error);
    expect(body.locked).toBe(false);
  });

  it("keeps exact-byte success", async () => {
    await expect(readTimedText({ response: new Response("€") }, { maxResponseBytes: 3, strictUtf8: true }))
      .resolves.toBe("€");
  });
});
