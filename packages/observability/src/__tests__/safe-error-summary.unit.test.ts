import { redactSecrets } from "@jini-ai/core/redaction";
import { describe, expect, it, vi } from "vitest";
import * as root from "../support-bundle/index.js";
import { redactedError, safeErrorSummary } from "../index.js";

describe("safeErrorSummary", () => {
  it("shares the same functions between both entry points", () => {
    expect(root.safeErrorSummary).toBe(safeErrorSummary);
    expect(root.redactedError).toBe(redactedError);
  });

  it.each([
    ["offline", "THROWN_STRING", "offline"],
    [42, "THROWN_NUMBER", "42"],
    [123n, "THROWN_BIGINT", "123"],
    [Symbol("offline"), "THROWN_SYMBOL", "Symbol(offline)"],
    [false, "THROWN_BOOLEAN", "false"],
    [null, "THROWN_NULL", "null"],
    [undefined, "THROWN_UNDEFINED", "undefined"],
    [{ message: "offline", hidden: "private payload" }, "THROWN_OBJECT", "offline"],
    [{ detail: "private payload" }, "THROWN_OBJECT", "Non-Error thrown: object"],
    [() => "private payload", "THROWN_FUNCTION", "Non-Error thrown: function"],
    [new TypeError("offline"), "ERROR", "offline"],
    [new Error(), "ERROR", "Error"],
    [new AggregateError([], "offline"), "AGGREGATE_ERROR", "offline"],
  ])("summarizes thrown value at case %#", (error, code, message) => {
    expect(safeErrorSummary({ error })).toEqual({ code, message, truncated: false });
  });

  it("redacts the top-level message, cause chain, and aggregate members with core's policy", () => {
    const options = {
      exactSecrets: ["private value"],
      extraPatterns: [{ name: "host_token", regex: /HOST-[0-9]+/g }],
    };
    const error = new AggregateError(
      [new Error("owner alice@example.test"), "member HOST-9876"],
      "failed: private value",
      { cause: new Error("password=example-password", { cause: 503 }) },
    );
    const input = [
      "failed: private value",
      "Caused by: password=example-password",
      "Caused by: 503",
      "Aggregate member: owner alice@example.test",
      "Aggregate member: member HOST-9876",
    ].join("\n");
    const result = safeErrorSummary({ error }, options);
    expect(result).toEqual({
      code: "AGGREGATE_ERROR", message: redactSecrets({ input }, options), truncated: false,
    });
    for (const secret of ["private value", "example-password", "alice@example.test", "HOST-9876"]) {
      expect(result.message).not.toContain(secret);
    }
  });

  it("redacts a full secret before cutting through the secret's original position", () => {
    const error = "failed: private-host-secret";
    expect(safeErrorSummary({ error }, { exactSecrets: ["private-host-secret"], maxLength: 12 }))
      .toEqual({ code: "THROWN_STRING", message: "failed: [RED", truncated: true });
  });

  it("uses a 1024-unit limit by default, including for invalid limits", () => {
    const error = "x".repeat(1025);
    const expected = { code: "THROWN_STRING", message: "x".repeat(1024), truncated: true };
    expect(safeErrorSummary({ error })).toEqual(expected);
    expect(safeErrorSummary({ error }, { maxLength: -1 })).toEqual(expected);
    expect(safeErrorSummary({ error }, { maxLength: 1.5 })).toEqual(expected);
    expect(safeErrorSummary({ error }, { maxLength: Infinity })).toEqual(expected);
    expect(safeErrorSummary({ error }, { maxLength: 0 }))
      .toEqual({ code: "THROWN_STRING", message: "", truncated: true });
    expect(safeErrorSummary({ error: "xy" }, { maxLength: 2 }).truncated).toBe(false);
  });

  it("preserves a safe own code regardless of message length or error class", () => {
    const code = "E_HOST.timeout-2";
    const cause = Object.assign(new Error("offline"), { code: "E_CAUSE" });
    const error = Object.assign(new TypeError("different", { cause }), { code });
    expect(safeErrorSummary({ error }, { maxLength: 0 }).code).toBe(code);
    expect(safeErrorSummary({ error: { code, message: "another message" } }).code).toBe(code);
    expect(safeErrorSummary({ error: new Error("offline", { cause }) }).code).toBe("ERROR");
    expect(safeErrorSummary({ error: Object.create({ code }) }).code).toBe("THROWN_OBJECT");
  });

  it.each(["", "line\nbreak", "trailing\n", "5NOT_IDENTIFIER", "X".repeat(65), 42, "ghp_" + "A".repeat(36)])(
    "falls back for unsafe code %p",
    (code) => {
      const error = Object.assign(new Error("offline"), { code });
      expect(safeErrorSummary({ error }).code).toBe("ERROR");
    },
  );

  it("drops exact-secret and extra-pattern matches from the code field", () => {
    const error = Object.assign(new Error("offline"), { code: "HOST_SECRET" });
    expect(safeErrorSummary({ error }, { exactSecrets: ["HOST_SECRET"] }).code).toBe("ERROR");
    expect(safeErrorSummary({ error }, {
      extraPatterns: [{ name: "host_token", regex: /HOST_SECRET/g }],
    }).code).toBe("ERROR");
  });

  it("omits circular object fields and detects cycles in cause and aggregate links", () => {
    const object: { self?: unknown } = {};
    object.self = object;
    expect(safeErrorSummary({ error: object }).message).toBe("Non-Error thrown: object");

    const aggregate = new AggregateError([], "outer");
    const cause = new Error("inner", { cause: aggregate });
    aggregate.cause = cause;
    aggregate.errors.push(aggregate, cause);
    expect(safeErrorSummary({ error: aggregate })).toEqual({
      code: "AGGREGATE_ERROR",
      message: "outer\nCaused by: inner\nCaused by: [Circular error]\nAggregate member: [Circular error]\nAggregate member: inner\nCaused by: [Circular error]",
      truncated: false,
    });
  });

  it("bounds the number of visited causes and aggregate members", () => {
    let chain: Error | undefined;
    for (let index = 0; index < 100; index += 1) chain = new Error("link", { cause: chain });
    expect(safeErrorSummary({ error: chain }, { maxLength: 4096 })).toEqual({
      code: "ERROR",
      message: ["link", ...Array<string>(31).fill("Caused by: link")].join("\n"),
      truncated: true,
    });
    const error = new AggregateError(Array<string>(100).fill("item"), "outer");
    expect(safeErrorSummary({ error }, { maxLength: 4096 })).toEqual({
      code: "AGGREGATE_ERROR",
      message: ["outer", ...Array<string>(31).fill("Aggregate member: item")].join("\n"),
      truncated: true,
    });
  });

  it("does not invoke getters, serialization hooks or toString", () => {
    const fail = vi.fn(() => { throw new Error("private payload"); });
    const error = new AggregateError([], "unreadable");
    for (const key of ["message", "code", "cause", "errors", "stack", "toString", "toJSON"]) {
      Object.defineProperty(error, key, { get: fail });
    }
    expect(safeErrorSummary({ error })).toEqual({
      code: "AGGREGATE_ERROR", message: "Error", truncated: false,
    });
    expect(safeErrorSummary({ error: { toString: fail, toJSON: fail } }).message)
      .toBe("Non-Error thrown: object");
    expect(fail).not.toHaveBeenCalled();
  });

  it("handles revoked proxies and individual throwing descriptor traps", () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(safeErrorSummary({ error: proxy })).toEqual({
      code: "THROWN_OBJECT", message: "Non-Error thrown: object", truncated: false,
    });
    const error = new Proxy({ message: "offline" }, {
      getOwnPropertyDescriptor(target, key) {
        if (key === "code") throw new Error("private payload");
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    expect(safeErrorSummary({ error })).toEqual({
      code: "THROWN_OBJECT", message: "offline", truncated: false,
    });
  });

  it("discards raw text when the redaction configuration throws", () => {
    const options = { get exactSecrets(): string[] { throw new Error("private payload"); } };
    expect(safeErrorSummary({ error: "private payload" }, options)).toEqual({
      code: "THROWN_STRING", message: "", truncated: true,
    });
  });
});
