import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { createLogBuffer } from "../log-buffer.js";

const at = "2026-12-18T12:00:00.000Z";
const now = () => new Date(at);
const record = { level: "info", source: "worker" } as const;

describe("createLogBuffer", () => {
  it("keeps the newest entries in order across wraparound and leaves prior snapshots intact", () => {
    const buffer = createLogBuffer({ maxEntries: 2, now });
    buffer.append({ ...record, message: "first" });
    buffer.append({ ...record, message: "second" });
    const snapshot = buffer.entries();

    buffer.append({ ...record, message: "third" });
    buffer.append({ ...record, message: "fourth" });

    expect(snapshot).toEqual([
      { ...record, seq: 1, at, message: "first" },
      { ...record, seq: 2, at, message: "second" },
    ]);
    expect(buffer.entries()).toEqual([
      { ...record, seq: 3, at, message: "third" },
      { ...record, seq: 4, at, message: "fourth" },
    ]);
    expect(Object.isFrozen(buffer.entries()[0])).toBe(true);
  });

  it("counts serialized UTF-8 bytes and cuts a single record too big for the whole buffer", () => {
    const line = JSON.stringify({ ...record, seq: 1, at, message: "🦊" }) + "\n";
    const buffer = createLogBuffer({ maxEntries: 10, maxBytes: Buffer.byteLength(line) * 2, now });
    buffer.append({ ...record, message: "🦊" });
    buffer.append({ ...record, message: "🌱" });
    expect(buffer.entries().map(({ seq }) => seq)).toEqual([1, 2]);

    buffer.append({ ...record, message: "🧵🧵" });
    // Three records overflow the cap, and the two newer records also exceed it by four bytes.
    expect(buffer.entries().map(({ seq }) => seq)).toEqual([3]);

    buffer.append({ ...record, message: "🦊".repeat(100) });
    const [kept] = buffer.entries();
    expect(kept).toMatchObject({ seq: 4, message: expect.stringMatching(/^(🦊)+ \[cut\]$/u) });
    expect(Buffer.byteLength(`${JSON.stringify(kept)}\n`)).toBeLessThanOrEqual(Buffer.byteLength(line) * 2);
    expect(buffer.cutCount?.()).toBe(1);
  });

  it("redacts formatted credentials before retaining the entry", () => {
    const buffer = createLogBuffer({ now });
    buffer.append({ ...record, message: "{ password: 'fixture-sample-82' }" });
    expect(buffer.entries()).toEqual([
      { ...record, seq: 1, at, message: "{ password: '[REDACTED:labeled_secret]' }" },
    ]);
  });

  it("rejects nonpositive and noninteger caps", () => {
    expect(() => createLogBuffer({ maxEntries: 0 })).toThrow(RangeError);
    expect(() => createLogBuffer({ maxBytes: Infinity })).toThrow(RangeError);
    expect(() => createLogBuffer({ maxBytes: 1.5 })).toThrow(RangeError);
  });
});
