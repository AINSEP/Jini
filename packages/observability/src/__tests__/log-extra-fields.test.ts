import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { installConsoleTee, type TeeableConsole } from "../console-tee.js";
import { createRotatingLogFileSink, hostLogFields, readLogFileEntries } from "../log-file.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const logIn = () => { const dir = mkdtempSync(join(tmpdir(), "log-extra-")); dirs.push(dir); return join(dir, "app.log"); };
const entry = { seq: 1, at: "2026-11-25T00:00:00.000Z", level: "info" as const, source: "server", message: "saved" };

it("keeps host fields at the top level, redacted, without replacing built-in ones, and reads them back", () => {
  const filePath = logIn();
  createRotatingLogFileSink({ filePath }).write({ entry, extra: { tenant: "acme", password: "hunter2-value", message: "spoofed", errorId: "spoofed", fields: "spoofed" } });
  const [record] = readLogFileEntries({ filePath })!;
  expect(record).toMatchObject({ message: "saved", tenant: "acme" });
  expect(record).not.toHaveProperty("errorId");
  expect(record).not.toHaveProperty("fields");
  expect(JSON.stringify(record)).not.toContain("hunter2-value");
  expect(Object.keys(hostLogFields({ record: record! })).sort()).toEqual(["password", "tenant"]);
});

it("drops the host fields first when a record is too big for a file", () => {
  const filePath = logIn();
  createRotatingLogFileSink({ filePath }, { maxBytes: 200 }).write({ entry, extra: { blob: "x".repeat(400) } });
  const [record] = readLogFileEntries({ filePath })!;
  expect(record).toMatchObject({ message: "saved" });
  expect(record).not.toHaveProperty("blob");
});

it("sends the terminal a host-formatted line built from redacted parts", () => {
  const printed: unknown[] = [];
  const buffered: string[] = [];
  const target = Object.fromEntries(["debug", "log", "info", "warn", "error"].map(name => [name, (line: unknown) => printed.push(line)])) as unknown as TeeableConsole;
  const uninstall = installConsoleTee({ buffer: { append: line => buffered.push(line.message) } }, {
    target, correlate: () => ({ runId: "run-1" }),
    formatLine: ({ level, message, runId }) => JSON.stringify({ level, runId, message }),
  });
  const secret = "abcdefghijklmnop".repeat(2);
  target.warn(`token=${["sk", "live", secret].join("-")}`);
  uninstall();
  expect(JSON.parse(printed[0] as string)).toMatchObject({ level: "warn", runId: "run-1" });
  expect(printed[0]).not.toContain(secret);
  expect(buffered[0]).not.toContain("{");
});
