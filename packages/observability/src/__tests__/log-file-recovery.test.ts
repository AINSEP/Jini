/** @file A failed write is a pause, not the end of the log: every file sink tries again after a short
 * wait, leaves no torn line behind, and keeps the older files it had. */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDurableIncidentFileSink, createRotatingLogFileSink, createRotatingTextLogSink, type LogEntry } from "../log-file.js";
import { LOG_RETRY_WAIT_MS } from "../log-retry.js";

const disk = vi.hoisted(() => ({ full: false, truncateFails: false, attempts: 0 }));
const noSpace = () => Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });

vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    appendFileSync(path: string, line: string, options: object) {
      disk.attempts += 1;
      if (!disk.full) return fs.appendFileSync(path, line, options);
      fs.appendFileSync(path, line.slice(0, 9), options);
      throw noSpace();
    },
    truncateSync(path: string, size: number) {
      if (disk.truncateFails) throw noSpace();
      fs.truncateSync(path, size);
    },
  };
});
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async appendFile(path: string, line: string, options: object) {
      disk.attempts += 1;
      if (!disk.full) return fs.appendFile(path, line, options);
      await fs.appendFile(path, line.slice(0, 9), options);
      throw noSpace();
    },
  };
});

const entry = (seq: number): LogEntry => ({ seq, at: "2026-12-18T12:00:00.000Z", level: "info", source: "worker", message: "line" });
const jsonl = (...rows: LogEntry[]) => rows.map(row => `${JSON.stringify(row)}\n`).join("");

let dir: string;
let filePath: string;
beforeEach(() => {
  Object.assign(disk, { full: false, truncateFails: false, attempts: 0 });
  vi.useFakeTimers({ toFake: ["performance"] });
  dir = mkdtempSync(join(tmpdir(), "jini-log-recovery-"));
  filePath = join(dir, "worker.log");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});
const wait = (ms = LOG_RETRY_WAIT_MS) => vi.advanceTimersByTime(ms);

describe("createRotatingLogFileSink after a full disk", () => {
  it("waits, tries again, and is healthy after a write succeeds", () => {
    const sink = createRotatingLogFileSink({ filePath });
    expect(sink.write({ entry: entry(1) })).toBe(true);
    disk.full = true;
    expect(sink.write({ entry: entry(2) })).toBe(false);
    expect(sink.isHealthy()).toBe(false);
    disk.full = false;
    wait(LOG_RETRY_WAIT_MS - 1);
    expect(sink.write({ entry: entry(3) })).toBe(false);
    expect(disk.attempts).toBe(2);
    wait(1);
    expect(sink.isHealthy()).toBe(false);
    expect(sink.write({ entry: entry(4) })).toBe(true);
    expect(sink.isHealthy()).toBe(true);
    expect(sink.write({ entry: entry(5) })).toBe(true);
    expect(readFileSync(filePath, "utf8")).toBe(jsonl(entry(1), entry(4), entry(5)));
    expect(readdirSync(dir)).toEqual(["worker.log"]);
  });

  it("keeps every older file through repeated failed tries", () => {
    writeFileSync(`${filePath}.1`, jsonl(entry(1)));
    writeFileSync(`${filePath}.2`, jsonl(entry(2)));
    const sink = createRotatingLogFileSink({ filePath }, { keepFiles: 3 });
    expect(sink.write({ entry: entry(3) })).toBe(true);
    disk.full = true;
    for (let seq = 4; seq < 10; seq += 1) {
      expect(sink.write({ entry: entry(seq) })).toBe(false);
      wait();
    }
    expect(disk.attempts).toBe(7);
    disk.full = false;
    expect(sink.write({ entry: entry(10) })).toBe(true);
    expect(readFileSync(filePath, "utf8")).toBe(jsonl(entry(3), entry(10)));
    expect(readFileSync(`${filePath}.1`, "utf8")).toBe(jsonl(entry(1)));
    expect(readFileSync(`${filePath}.2`, "utf8")).toBe(jsonl(entry(2)));
  });

  it("starts a new file when the torn line cannot be removed", () => {
    const sink = createRotatingLogFileSink({ filePath });
    expect(sink.write({ entry: entry(1) })).toBe(true);
    Object.assign(disk, { full: true, truncateFails: true });
    expect(sink.write({ entry: entry(2) })).toBe(false);
    disk.full = false;
    wait();
    expect(sink.write({ entry: entry(3) })).toBe(true);
    expect(readFileSync(filePath, "utf8")).toBe(jsonl(entry(3)));
    expect(readFileSync(`${filePath}.1`, "utf8")).toBe(jsonl(entry(1)) + jsonl(entry(2)).slice(0, 9));
  });

  it("recovers when the folder becomes usable", () => {
    const blocker = join(dir, "logs");
    writeFileSync(blocker, "not a directory");
    const nested = join(blocker, "worker.log");
    const sink = createRotatingLogFileSink({ filePath: nested });
    expect(sink.write({ entry: entry(1) })).toBe(false);
    rmSync(blocker);
    wait();
    expect(sink.write({ entry: entry(2) })).toBe(true);
    expect(readFileSync(nested, "utf8")).toBe(jsonl(entry(2)));
  });
});

it("the text sink writes whole lines again", () => {
  const sink = createRotatingTextLogSink({ filePath });
  expect(sink.write({ line: "first" })).toBe(true);
  disk.full = true;
  expect(sink.write({ line: "a line that is torn" })).toBe(false);
  expect(sink.isHealthy()).toBe(false);
  disk.full = false;
  wait();
  expect(sink.write({ line: "second" })).toBe(true);
  expect(sink.isHealthy()).toBe(true);
  expect(readFileSync(filePath, "utf8")).toBe("first\nsecond\n");
});

it("the incident sink rejects while the disk fails, then acknowledges again", async () => {
  const sink = createDurableIncidentFileSink({ filePath });
  await sink.write({ entry: entry(1) });
  disk.full = true;
  const failed = { reason: "storage-failure" };
  await expect(sink.write({ entry: entry(2) })).rejects.toMatchObject(failed);
  disk.full = false;
  await expect(sink.write({ entry: entry(3) })).rejects.toMatchObject(failed);
  expect(disk.attempts).toBe(2);
  wait();
  await sink.write({ entry: entry(4) });
  await sink.write({ entry: entry(5) });
  expect(readFileSync(filePath, "utf8")).toBe(jsonl(entry(1), entry(4), entry(5)));
  expect(existsSync(`${filePath}.1`)).toBe(false);
});

it("never lengthens a file that became shorter than its last known size", () => {
  const sink = createRotatingLogFileSink({ filePath });
  expect(sink.write({ entry: entry(1) })).toBe(true);
  writeFileSync(filePath, "");
  disk.full = true;
  expect(sink.write({ entry: entry(2) })).toBe(false);
  expect(readFileSync(filePath, "utf8")).not.toContain("\0");
});
