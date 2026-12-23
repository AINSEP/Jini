import { describe, expect, it, vi } from "vitest";

import { EgressRefusedError } from "@jini-ai/platform/http/guarded";
import { sendTextNotification } from "../index.js";

describe("sendTextNotification", () => {
  it.each([
    ["https://hooks.slack.com/services/T1/B1/test-secret", { text: "line 1\nline 2" }],
    ["https://discord.com/api/webhooks/123/test-secret", { content: "line 1\nline 2" }],
  ])("posts the provider's JSON payload to %s", async (url, body) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const signal = new AbortController().signal;
    await sendTextNotification({ url, text: "line 1\nline 2" }, { fetch, signal });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL(url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal,
    });
  });

  it.each([
    "bad-url",
    "http://hooks.slack.com/services/T1/B1/test-secret",
    "https://hooks.slack.com.example.org/services/T1/B1/test-secret",
    "https://hooks.slack.com:444/services/T1/B1/test-secret",
    "https://name:secret@hooks.slack.com/services/T1/B1/test-secret",
    "https://discord.com/login",
    "https://discord.com/api/webhooks/123/test-secret?wait=true",
  ])("refuses unsupported URLs before making a request (%s)", async (url) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(sendTextNotification({ url, text: "hello" }, { fetch })).rejects.toThrow(/notification webhook/i);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("posts to another https link only when the host opts in, and never to a private address", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const url = "https://hooks.example.com/notify?token=test-secret";
    await expect(sendTextNotification({ url, text: "hello" }, { fetch })).rejects.toMatchObject({ code: "unsupported-destination" });
    await sendTextNotification({ url, text: "hello" }, { fetch, allowAnyHttps: true });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL(url), expect.objectContaining({ body: JSON.stringify({ text: "hello" }), redirect: "error" }));
    await expect(sendTextNotification({ url: "https://169.254.169.254/x", text: "hello" }, { fetch, allowAnyHttps: true }))
      .rejects.toMatchObject({ code: "address-refused" });
  });

  it("needs an egress-checked fetch for any https link and reports its refusal", async () => {
    const url = "https://hooks.example.com/notify?token=test-secret";
    await expect(sendTextNotification({ url, text: "hello" }, { allowAnyHttps: true } as never)).rejects.toBeInstanceOf(TypeError);
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new EgressRefusedError({ message: url }));
    await expect(sendTextNotification({ url, text: "hello" }, { fetch, allowAnyHttps: true }))
      .rejects.toMatchObject({ code: "address-refused", message: expect.not.stringContaining("test-secret") });
  });

  it("reports a provider rejection without exposing the response body", async () => {
    const response = new Response("sensitive payload", { status: 429 });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
    await expect(sendTextNotification({
      url: "https://discord.com/api/webhooks/123/test-secret",
      text: "hello",
    }, { fetch })).rejects.toThrow(/^Notification webhook returned HTTP 429$/);
    expect(response.bodyUsed).toBe(true);
  });

  it("keeps destination credentials out of transport errors", async () => {
    const url = "https://discord.com/api/webhooks/123/test-secret";
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error(url));
    await expect(sendTextNotification({ url, text: "hello" }, { fetch })).rejects.toThrow(/^Notification webhook request failed$/);
  });
});
