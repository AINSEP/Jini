import { Buffer } from "node:buffer";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDurableIncidentFileSink, IncidentWriteError, createRotatingLogFileSink, createRotatingTextLogSink, installConsoleLogFile, readLogFileIncidents, readLogFileTail, type LogEntry } from "../log-file.js";

const entry = (seq: number, message = "🦊"): LogEntry => ({
  seq,
  at: "2026-12-18T12:00:00.000Z",
  level: "info",
  source: "worker",
  message,
});
const jsonl = (...rows: LogEntry[]) => rows.map(row => JSON.stringify(row) + "\n").join("");
const recordBytes = Buffer.byteLength(jsonl(entry(1)));

let dir: string;
let filePath: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "jini-log-file-"));
  filePath = join(dir, "worker.log");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("createRotatingLogFileSink", () => {
  it("fills exactly to the UTF-8 byte boundary, rotates on the next write, and drops the oldest file", () => {
    const options = { maxBytes: 2 * recordBytes, keepFiles: 3 };
    const first = createRotatingLogFileSink({ filePath }, options);
    expect(first.write({ entry: entry(1) })).toBe(true);
    expect(first.write({ entry: entry(2) })).toBe(true);
    expect(readdirSync(dir)).toEqual(["worker.log"]);
    expect(readFileSync(filePath)).toEqual(Buffer.from(jsonl(entry(1), entry(2))));

    const restarted = createRotatingLogFileSink({ filePath }, options);
    for (let seq = 3; seq <= 7; seq += 1) {
      expect(restarted.write({ entry: entry(seq) })).toBe(true);
    }
    expect(readdirSync(dir).sort()).toEqual(["worker.log", "worker.log.1", "worker.log.2"]);
    expect(readFileSync(filePath, "utf8")).toBe(jsonl(entry(7)));
    expect(readFileSync(filePath + ".1", "utf8")).toBe(jsonl(entry(5), entry(6)));
    expect(readFileSync(filePath + ".2", "utf8")).toBe(jsonl(entry(3), entry(4)));
  });

  it("masks contact details in a message and in the host's fields", () => {
    const filePath = join(dir, "worker.log");
    const sink = createRotatingLogFileSink({ filePath }, { maxBytes: 4_096, keepFiles: 2 });
    expect(sink.write({ entry: entry(1, "mail jane.roe@example.com on port 3000"),
      fields: { owner: "jane.roe@example.com", phone: 5551234567, pid: 4242 },
    })).toBe(true);
    const bytes = readFileSync(filePath, "utf8");
    expect(bytes).not.toContain("jane.roe");
    expect(bytes).not.toContain("5551234567");
    expect(bytes).toContain("on port 3000");
    expect(bytes).toContain('"pid":4242');
  });

  it("writes only redacted bytes even when called directly", () => {
    const sink = createRotatingLogFileSink({ filePath });
    const secret = "fixture-sample-82";
    expect(sink.write({ entry: entry(1, `{ password: '${secret}' }`) })).toBe(true);
    const bytes = readFileSync(filePath);
    expect(bytes.includes(Buffer.from(secret))).toBe(false);
    expect(bytes).toEqual(Buffer.from(jsonl(entry(1, "{ password: '[REDACTED:labeled_secret]' }"))));
  });

  it("drops an entry that cannot fit even when cut, and can retain only the active file", () => {
    const sink = createRotatingLogFileSink({ filePath }, { maxBytes: recordBytes, keepFiles: 1 });
    expect(sink.write({ entry: entry(1) })).toBe(true);
    expect(sink.write({ entry: entry(2, "🦊🦊") })).toBe(false);
    expect(readFileSync(filePath, "utf8")).toBe(jsonl(entry(1)));
    expect(sink.write({ entry: entry(3) })).toBe(true);
    expect(readFileSync(filePath, "utf8")).toBe(jsonl(entry(3)));
    expect(readdirSync(dir)).toEqual(["worker.log"]);
    expect(sink.isHealthy()).toBe(true);
  });

  it("writes an oversized record cut short, dropping its fields first, and counts the cuts", () => {
    const maxBytes = recordBytes + 40;
    const sink = createRotatingLogFileSink({ filePath }, { maxBytes, keepFiles: 1 });
    expect(sink.write({ entry: entry(1), fields: { detail: "x".repeat(200) } })).toBe(true);
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toMatchObject({ message: "🦊", fields: "[cut]" });
    expect(sink.write({ entry: entry(2, "word ".repeat(100)) })).toBe(true);
    const written = readFileSync(filePath);
    expect(written.byteLength).toBeLessThanOrEqual(maxBytes);
    expect(JSON.parse(written.toString("utf8"))).toMatchObject({ seq: 2, message: expect.stringMatching(/^word .* \[cut\]$/) });
    expect(sink.cutCount?.()).toBe(2);
  });

  it("starts a clean file after an interrupted write and prunes excess generations on restart", () => {
    writeFileSync(filePath, '{"seq":');
    writeFileSync(filePath + ".1", jsonl(entry(1)));
    writeFileSync(filePath + ".2", jsonl(entry(2)));
    writeFileSync(filePath + ".notes", "unrelated");
    const sink = createRotatingLogFileSink({ filePath }, { keepFiles: 2 });
    expect(sink.write({ entry: entry(3) })).toBe(true);
    expect(readFileSync(filePath, "utf8")).toBe(jsonl(entry(3)));
    expect(readFileSync(filePath + ".1", "utf8")).toBe('{"seq":');
    expect(readdirSync(dir).sort()).toEqual(["worker.log", "worker.log.1", "worker.log.notes"]);
  });

  it("reports filesystem failure and stays unhealthy while the disk keeps failing", () => {
    writeFileSync(filePath, "not a directory");
    const sink = createRotatingLogFileSink({ filePath: join(filePath, "capture.log") });
    expect(sink.write({ entry: entry(1) })).toBe(false);
    expect(sink.isHealthy()).toBe(false);
    expect(sink.write({ entry: entry(2) })).toBe(false);
    expect(readFileSync(filePath, "utf8")).toBe("not a directory");
  });
});

describe("readLogFileTail", () => {
  it("returns the last N lines oldest first across multiple rotations", () => {
    const sink = createRotatingLogFileSink({ filePath }, { maxBytes: recordBytes, keepFiles: 4 });
    for (let seq = 1; seq <= 4; seq += 1) expect(sink.write({ entry: entry(seq) })).toBe(true);
    const expected = [2, 3, 4].map(seq => JSON.stringify(entry(seq)));
    expect(readLogFileTail({ filePath }, { maxLines: 3, keepFiles: 4 })).toEqual(expected);
    expect(readLogFileTail({ filePath }, { maxLines: 1, keepFiles: 4 })).toEqual(expected.slice(-1));
  });

  it("preserves blank lines, an unterminated tail and UTF-8 split across read chunks", () => {
    const longLine = "prefix🦊" + "x".repeat(65_532);
    writeFileSync(filePath, `older\r\n\r\n${longLine}\r\n`);
    writeFileSync(filePath + ".2", "archived");
    expect(readLogFileTail({ filePath }, { maxLines: 4 })).toEqual(["archived", "older", "", longLine]);
    expect(readLogFileTail({ filePath }, { maxLines: 2 })).toEqual(["", longLine]);
    expect(readLogFileTail({ filePath }, { maxLines: 0 })).toEqual([]);
    expect(readLogFileTail({ filePath: join(dir, "absent") })).toEqual([]);
  });

  it("shares the byte budget across generations and omits a truncated line", () => {
    writeFileSync(filePath, "new\n");
    writeFileSync(filePath + ".1", "old🦊\nlast\n");
    writeFileSync(filePath + ".2", "older\n");
    expect(readLogFileTail({ filePath }, { maxBytes: 13 })).toEqual(["last", "new"]);
    expect(readLogFileTail({ filePath }, { maxBytes: 0 })).toEqual([]);
  });

  it("does not return a suffix of an over-budget unterminated line", () => {
    writeFileSync(filePath, "older\n" + "x".repeat(128 * 1024));
    expect(readLogFileTail({ filePath }, { maxLines: 1, maxBytes: 64 * 1024 })).toEqual([]);
  });

  it("rebuilds an unterminated line with split UTF-8 characters at two chunk boundaries", () => {
    const chunkBytes = 64 * 1024;
    // The reader starts at EOF. Both boundaries fall halfway through a four-byte character.
    const longLine = `start🦊${"x".repeat(chunkBytes - 4)}🦊${"y".repeat(chunkBytes - 2)}`;
    writeFileSync(filePath, `older\n${longLine}`);
    expect(readLogFileTail({ filePath }, { maxLines: 1 })).toEqual([longLine]);
    expect(readLogFileTail({ filePath }, { maxLines: 2 })).toEqual(["older", longLine]);
  });
});

describe("installConsoleLogFile", () => {
  it("tees a formatted call through redaction into the console, ring and file, then restores the target", () => {
    const original = vi.fn();
    const target = { debug: vi.fn(), log: vi.fn(), info: vi.fn(), warn: original, error: vi.fn() };
    const capture = installConsoleLogFile({ filePath }, {
      target,
      source: "worker",
      buffer: { now: () => new Date(entry(1).at) },
    });
    const secret = "fixture-sample-82";
    target.warn("incident: %s", `password=${secret}\nsecond line`);
    const message = "incident: password=[REDACTED:labeled_secret]\nsecond line";
    const stored = { ...entry(1, message), level: "warn" } as const;
    expect(original.mock.calls).toEqual([[message]]);
    expect(capture.buffer.entries()).toEqual([stored]);
    expect(readFileSync(filePath)).toEqual(Buffer.from(jsonl(stored)));
    expect(readLogFileTail({ filePath })).toEqual([JSON.stringify(stored)]);

    capture.uninstall();
    capture.uninstall();
    expect(target.warn).toBe(original);
    target.warn("outside capture");
    expect(original.mock.calls).toEqual([[message], ["outside capture"]]);
    expect(capture.buffer.entries()).toEqual([stored]);
    expect(readFileSync(filePath)).toEqual(Buffer.from(jsonl(stored)));
  });

  it("keeps redacted metadata on both captured and directly written records", () => {
    const target = { debug: vi.fn(), log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const metadata = { traceId: "trace-1", spanId: "span-2", release: "1.2.3", environment: "owner@example.com" };
    const expected = { ...metadata, environment: "[REDACTED:email]" };
    const capture = installConsoleLogFile({ filePath }, { target, correlate: () => metadata });

    target.log("captured");
    expect(capture.buffer.entries()).toEqual([expect.objectContaining(expected)]);
    expect(capture.file.write({ entry: { ...entry(2), ...metadata } })).toBe(true);
    expect(readLogFileIncidents({ filePath }).incidents).toEqual([
      expect.objectContaining({ ...expected, message: "captured" }),
      expect.objectContaining({ ...expected, seq: 2 }),
    ]);
    capture.uninstall();
  });

  it("keeps the original console and bounded ring working when the disk fails", () => {
    writeFileSync(filePath, "not a directory");
    const original = vi.fn();
    const target = { debug: vi.fn(), log: original, info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const capture = installConsoleLogFile({ filePath: join(filePath, "capture.log") }, {
      target,
      buffer: { maxEntries: 1 },
    });
    target.log("first");
    target.log("second");
    expect(original.mock.calls).toEqual([["first"], ["second"]]);
    expect(capture.buffer.entries().map(({ seq, message }) => [seq, message])).toEqual([[2, "second"]]);
    expect(capture.file.isHealthy()).toBe(false);
    capture.uninstall();
  });
});

it("acknowledges each queued incident after writing it and reports oversized records", async () => {
  const sink = createDurableIncidentFileSink({ filePath }, { maxBytes: recordBytes });
  await expect(sink.write({ entry: entry(0, "oversized record") })).rejects.toMatchObject({ reason: "record-too-large" });
  await Promise.all([sink.write({ entry: entry(1) }), sink.write({ entry: entry(2) })]);
  expect(readFileSync(filePath, "utf8")).toBe(jsonl(entry(2)));
  expect(readFileSync(filePath + ".1", "utf8")).toBe(jsonl(entry(1)));
});

it("rejects failed incident writes with a typed storage failure", async () => {
  writeFileSync(filePath, "not a directory");
  const sink = createDurableIncidentFileSink({ filePath: join(filePath, "incidents.log") });
  await expect(sink.write({ entry: entry(1) })).rejects.toBeInstanceOf(IncidentWriteError);
  await expect(sink.write({ entry: entry(2) })).rejects.toMatchObject({ reason: "storage-failure" });
  expect(readFileSync(filePath, "utf8")).toBe("not a directory");
});

describe("plain lines and host fields", () => {
  it("writes redacted lines as given, masking a key block across calls", () => {
    const sink = createRotatingTextLogSink({ filePath });
    for (const line of ["start\n", "-----BEGIN PRIVATE KEY-----", "MIIBbody", "-----END PRIVATE KEY-----", "password=hunter2hunter2"]) {
      expect(sink.write({ line })).toBe(true);
    }
    expect(readFileSync(filePath, "utf8")).toBe("start\n[REDACTED:credential]\npassword=[REDACTED:labeled_secret]\n");
  });

  it("cuts a plain line too long for a file and counts it", () => {
    const sink = createRotatingTextLogSink({ filePath }, { maxBytes: 40 });
    expect(sink.write({ line: "word ".repeat(50) })).toBe(true);
    const written = readFileSync(filePath, "utf8");
    expect(written).toMatch(/^word .* \[cut\]\n$/);
    expect(Buffer.byteLength(written)).toBeLessThanOrEqual(40);
    expect(sink.cutCount?.()).toBe(1);
  });

  it("keeps a host's extra fields, redacted", () => {
    const sink = createRotatingLogFileSink({ filePath });
    expect(sink.write({ entry: entry(1), fields: { jobId: "job-7", password: "hunter2" } })).toBe(true);
    const record = JSON.parse(readFileSync(filePath, "utf8"));
    expect(record.fields.jobId).toBe("job-7");
    expect(JSON.stringify(record)).not.toContain("hunter2");
  });

  it("masks ingress identifiers before persisting incident metadata", async () => {
    const sink = createDurableIncidentFileSink({ filePath });
    await sink.write({ entry: entry(1), metadata: { ingressId: "owner@example.com" } });
    expect(readLogFileIncidents({ filePath }).incidents).toEqual([{ ...entry(1), ingressId: "[REDACTED:email]" }]);
  });

  it("reads incidents back parsed, counting a half-written line", async () => {
    const sink = createDurableIncidentFileSink({ filePath });
    const metadata = { errorId: "err-1", ingressId: "ingress-2", spanId: "span-3", release: "1.2.3" };
    await sink.write({ entry: { ...entry(1), traceId: "trace-4", environment: "test" }, metadata, fields: { code: "disk_full" } });
    appendFileSync(filePath, '{"seq":2,"at":"');
    const { incidents, skipped } = readLogFileIncidents({ filePath });
    expect(incidents).toEqual([{ ...entry(1), ...metadata, traceId: "trace-4", environment: "test", fields: { code: "disk_full" } }]);
    expect(skipped).toBe(1);
  });
});

it("expires only stale log generations and resets an idle writer", () => {
  for (const suffix of ["", ".1", ".2", ".other"]) writeFileSync(filePath + suffix, "old\n");
  for (const suffix of ["", ".2", ".other"]) utimesSync(filePath + suffix, 1, 1);
  const sink = createRotatingLogFileSink({ filePath }, { maxAgeMs: 60_000 });
  expect(sink.write({ entry: entry(1) })).toBe(true);
  expect(readFileSync(filePath, "utf8")).toEqual(jsonl(entry(1)));
  expect(readdirSync(dir).sort()).toEqual(["worker.log", "worker.log.1", "worker.log.other"]);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
  try {
    expect(sink.write({ entry: entry(2) })).toBe(true);
    expect(readFileSync(filePath, "utf8")).toEqual(jsonl(entry(2)));
  } finally {
    clock.mockRestore();
  }
});

it("applies file expiry to durable incident writes", async () => {
  writeFileSync(filePath, "old\n");
  utimesSync(filePath, 1, 1);
  const sink = createDurableIncidentFileSink({ filePath }, { maxAgeMs: 60_000 });
  await sink.write({ entry: entry(1) });
  expect(readFileSync(filePath, "utf8")).not.toContain("old\n");
});
