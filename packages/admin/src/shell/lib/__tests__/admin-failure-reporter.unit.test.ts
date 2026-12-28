import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserFacingError } from "@jini-ai/core";
import { describeRequestFailure, formatUserFacingError } from "@jini-ai/core";
import { createAdminFailureReporter, isClipboardRefusal, type AdminDecodedError } from "../admin-failure-reporter.js";
import { setAdminDraftIdentity } from "../admin-draft-identity.js";

/**
 * @file `createAdminFailureReporter` — the disclosure rules, driven through a fake channel and a
 * small fake vocabulary. The host's own request-stack integration tests pin its real vocabulary.
 */

function fakeChannel() {
  const published: Array<{ failure: UserFacingError; generation?: number }> = [];
  return { published, generation: 7, publish(input: { failure: UserFacingError; generation?: number }) { published.push(input); }, getGeneration() { return this.generation; } };
}

/** Same shape as the protocol decoder: nested `{error: {...}}` or flat body. */
function decodeError({ body }: { body: unknown }): AdminDecodedError {
  const record = (body ?? {}) as Record<string, unknown>;
  const nested = record.error !== null && typeof record.error === "object" ? record.error as Record<string, unknown> : record;
  return { details: nested.details, ...(typeof nested.requestId === "string" ? { requestId: nested.requestId } : {}) };
}

function build() {
  const channel = fakeChannel();
  const reporter = createAdminFailureReporter({
    channel,
    vocabulary: { nouns: { posts: { singular: "post", plural: "posts" } } },
    redaction: {},
    appVersion: "Host Admin 1.0.0",
    jiniVersion: "0.7.3",
    decodeError,
    notRunningCodes: new Set(["PARKED"]),
    formatUserFacingError,
    describeRequestFailure,
  }, { now: () => new Date("2026-11-23T00:00:00.000Z"), mintErrorId: () => "local-1" });
  return { channel, reporter };
}

const last = (channel: ReturnType<typeof fakeChannel>) => channel.published.at(-1)?.failure;

beforeEach(() => setAdminDraftIdentity({ id: "owner" }));
afterEach(() => setAdminDraftIdentity({ id: null }));

describe("createAdminFailureReporter", () => {
  it("returns the bound channel and publishes with the captured generation", () => {
    const { channel, reporter } = build();
    expect(reporter.adminFailureChannel).toBe(channel);
    reporter.publishAdminFailure({ body: { errorId: "incident-1" }, path: "/posts/ID", method: "PUT", status: 500, generation: 3 });
    expect(channel.published[0]?.generation).toBe(3);
    expect(last(channel)).toMatchObject({ errorId: "incident-1", cause: "The error ID identifies the server report.", appVersion: "Host Admin 1.0.0", jiniVersion: "0.7.3" });
  });

  it("a non-string details id falls through to the flat id instead of hiding every id", () => {
    const { channel, reporter } = build();
    reporter.publishAdminFailure({ body: { details: { errorId: 123 }, errorId: "ERR-0123-4567-89AB-CDEF" }, path: "/posts/ID", method: "PUT", status: 500, generation: 1 });
    expect(last(channel)?.errorId).toBe("ERR-0123-4567-89AB-CDEF");
    reporter.publishAdminFailure({ body: { error: { details: { errorId: null }, requestId: "req-7" } }, path: "/posts/ID", method: "PUT", status: 500, generation: 1 });
    expect(last(channel)?.errorId).toBe("req-7");
  });

  it("swaps post wording for page when the caller says the row is a page", () => {
    const { channel, reporter } = build();
    const failure = formatUserFacingError({ message: "The post failed.", action: "Reload posts.", step: "Saving post", cause: "approved" }, { errorId: "a" });
    reporter.publishAdminFailure({ body: { error: { details: { failure } } }, path: "/posts/ID", method: "PUT", status: 500, generation: 1, entry: "page" });
    expect(last(channel)).toMatchObject({ message: "The page failed.", action: "Reload pages." });
  });

  it("fills the versions and time an approved server failure left out, keeping the ones it sent", () => {
    const { channel, reporter } = build();
    const failure = { message: "The post failed.", action: "Reload posts.", step: "Saving post", cause: "approved" };
    reporter.publishAdminFailure({ body: { details: { failure } }, path: "/posts/ID", method: "PUT", status: 500, generation: 1 });
    expect(last(channel)).toMatchObject({ time: "2026-11-23T00:00:00.000Z", appVersion: "Host Admin 1.0.0", jiniVersion: "0.7.3" });
    reporter.publishAdminFailure({ body: { details: { failure: { ...failure, time: "2026-01-01T00:00:00.000Z", appVersion: "Server 2", jiniVersion: "9" } } }, path: "/posts/ID", method: "PUT", status: 500, generation: 1 });
    expect(last(channel)).toMatchObject({ time: "2026-01-01T00:00:00.000Z", appVersion: "Server 2", jiniVersion: "9" });
  });

  it("preserves capitalization, plurals and word boundaries when adapting approved page wording", () => {
    const { channel, reporter } = build();
    const failure = {
      message: "Post and posts failed beside a postscript.", action: "Retry Posts, then post.",
      step: "Saving Post", cause: "Post storage refused.",
      errorId: "server-page", time: "2026-11-22T12:00:00.000Z", appVersion: "Server 2.0", jiniVersion: "0.7.2",
    };
    reporter.publishAdminFailure({ body: { details: { failure } }, path: "/posts/ID", method: "PUT", status: 500, generation: 4, entry: "page" });
    expect(channel.published).toHaveLength(1);
    expect(channel.published[0]).toMatchObject({ generation: 4, failure: {
      message: "Page and pages failed beside a postscript.", action: "Retry Pages, then page.",
      step: "Saving Page", cause: "Post storage refused.",
      errorId: "server-page", time: "2026-11-22T12:00:00.000Z", appVersion: "Server 2.0", jiniVersion: "0.7.2",
    } });
  });

  it("preserves approved post wording when the caller does not identify a page", () => {
    const { channel, reporter } = build();
    const failure = {
      message: "Post and posts failed.", action: "Reload Posts.", step: "Saving post", cause: "Post storage refused.",
      errorId: "server-post", time: "2026-11-22T12:00:00.000Z", appVersion: "Server 2.0", jiniVersion: "0.7.2",
    };
    reporter.publishAdminFailure({ body: { details: { failure } }, path: "/posts/ID", method: "PUT", status: 500, generation: 4 });
    expect(channel.published).toHaveLength(1);
    expect(channel.published[0]).toMatchObject({ generation: 4, failure: {
      message: "Post and posts failed.", action: "Reload Posts.", step: "Saving post", cause: "Post storage refused.",
      errorId: "server-post", time: "2026-11-22T12:00:00.000Z", appVersion: "Server 2.0", jiniVersion: "0.7.2",
    } });
  });

  it("names method and redacted path plus the small server reply for an unlisted route after sign-in", () => {
    const { channel, reporter } = build();
    reporter.publishAdminFailure({ body: { error: "Nope", code: "BAD_THING" }, path: "/widgets/ID123?token=x", method: "post", status: 502, generation: 1 }, { basePath: "/api/v1" });
    expect(last(channel)?.step).toBe("POST /api/v1/widgets/:id (HTTP 502)");
    expect(last(channel)?.cause).toContain("The server answered BAD_THING: Nope.");
  });

  it("keeps the server's sentence and next step when the reply carries extra keys, showing only known fields", () => {
    const { channel, reporter } = build();
    const body = { error: "Port in use", code: "AGENT_FAILED", action: "Restart the site.", reasonCode: "PORT", errorId: "ERR-1", internal: "SECRET_CANARY" };
    reporter.publishAdminFailure({ body, path: "/widgets/ID", method: "POST", status: 503, generation: 1 });
    expect(last(channel)?.cause).toContain("The server answered AGENT_FAILED: Port in use. Restart the site.");
    expect(last(channel)?.errorId).toBe("ERR-1");
    expect(last(channel)?.copyText).not.toContain("SECRET_CANARY");
  });

  it.each([
    { length: 299, error: "Queue full. ".repeat(25).slice(0, 299), accepted: true },
    { length: 300, error: "Queue full. ".repeat(25), accepted: true },
    { length: 301, error: "Queue full. ".repeat(25) + "!", accepted: false },
  ])("discloses a $length-character server error only when it fits the 300-character limit", ({ error, accepted }) => {
    const { channel, reporter } = build();
    reporter.publishAdminFailure({ body: { error, code: "BUSY" }, path: "/widgets/ID", method: "POST", status: 502, generation: 5 });
    const incident = "The server did not provide an incident ID for this response.";
    expect(channel.published).toHaveLength(1);
    expect(last(channel)?.step).toBe("POST /widgets/:id (HTTP 502)");
    expect(last(channel)?.cause).toBe(accepted ? `${incident} The server answered BUSY: ${error}.` : incident);
  });

  it.each([
    { label: "one-letter", code: "A" },
    { label: "two-letter", code: "AB" },
    { label: "mixed-character", code: "A0_" },
    { label: "64-character", code: "A".repeat(64) },
  ])("discloses a valid $label server code on an authenticated unlisted route", ({ code }) => {
    const { channel, reporter } = build();
    reporter.publishAdminFailure({ body: { error: "Try later", code }, path: "/widgets/ID", method: "POST", status: 502, generation: 5 });
    expect(channel.published).toHaveLength(1);
    expect(last(channel)?.cause).toBe(`The server did not provide an incident ID for this response. The server answered ${code}: Try later.`);
  });

  it.each([
    { label: "empty", code: "" },
    { label: "leading digit", code: "1BAD" },
    { label: "leading underscore", code: "_BAD" },
    { label: "lowercase", code: "bad" },
    { label: "leading space", code: " BAD" },
    { label: "trailing space", code: "BAD " },
    { label: "hyphen", code: "BAD-CODE" },
    { label: "embedded newline", code: "BAD\nCODE" },
    { label: "trailing punctuation", code: "BAD!" },
    { label: "65-character", code: "A".repeat(65) },
    { label: "final newline", code: "BAD\n" },
  ])("withholds a server reply with a $label code", ({ code }) => {
    const { channel, reporter } = build();
    reporter.publishAdminFailure({ body: { error: "Try later", code }, path: "/widgets/ID", method: "POST", status: 502, generation: 5 });
    expect(channel.published).toHaveLength(1);
    expect(last(channel)?.step).toBe("POST /widgets/:id (HTTP 502)");
    expect(last(channel)?.cause).toBe("The server did not provide an incident ID for this response.");
    expect(last(channel)?.copyText).not.toContain("Try later");
  });

  it("ignores approved server wording and server text when signed out", () => {
    setAdminDraftIdentity({ id: null });
    const { channel, reporter } = build();
    const failure = formatUserFacingError({ message: "SECRET_CANARY", action: "x", step: "x", cause: "x" }, {});
    reporter.publishAdminFailure({ body: { error: "SECRET_CANARY", code: "BAD", details: { failure } }, path: "/widgets/1", status: 0, generation: 1 });
    expect(last(channel)?.copyText).not.toContain("SECRET_CANARY");
    expect(last(channel)?.step).toBe("Request /widgets/:id (no server response)");
  });

  it("keeps client errors and not-running reads off the page-wide notice, writes stay loud", () => {
    const { reporter } = build();
    expect(reporter.isPageWideFailure({ status: 404, method: "GET" })).toBe(false);
    expect(reporter.isPageWideFailure({ status: 503, method: "get", code: "PARKED" })).toBe(false);
    expect(reporter.isPageWideFailure({ status: 503, method: "POST", code: "PARKED" })).toBe(true);
    expect(reporter.isPageWideFailure({ status: 0, method: "GET" })).toBe(true);
  });

  it("publishes a local failure with a minted id at the current generation", () => {
    const { channel, reporter } = build();
    reporter.publishLocalAdminFailure({ message: "Copy failed.", action: "Try again.", step: "Copy", cause: new Error("boom") });
    expect(channel.published[0]).toMatchObject({ generation: 7, failure: { errorId: "local-1", time: "2026-11-23T00:00:00.000Z" } });
  });
});

it("treats only a NotAllowedError DOMException as a clipboard refusal", () => {
  expect(isClipboardRefusal({ error: new DOMException("no", "NotAllowedError") })).toBe(true);
  expect(isClipboardRefusal({ error: new Error("no") })).toBe(false);
});

it("uses the default host clock and UUID to publish local failures when no generators are injected", () => {
  vi.useFakeTimers({ now: new Date("2026-07-20T01:02:03.000Z") });
  vi.stubGlobal("crypto", { randomUUID: () => "12345678-1234-4123-8123-123456789abc" });
  try {
    const channel = fakeChannel();
    const reporter = createAdminFailureReporter({
      channel, vocabulary: { nouns: {} }, redaction: {}, appVersion: "host", jiniVersion: "engine", decodeError,
      notRunningCodes: new Set(), formatUserFacingError, describeRequestFailure,
    });
    reporter.publishLocalAdminFailure({ message: "Copy failed.", action: "Try again.", step: "Copy", cause: "Clipboard offline" }, { generation: 2 });
    expect(channel.published).toHaveLength(1);
    expect(channel.published[0]).toMatchObject({ generation: 2, failure: {
      message: "Copy failed.", errorId: "12345678-1234-4123-8123-123456789abc", time: "2026-07-20T01:02:03.000Z",
    } });
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});
