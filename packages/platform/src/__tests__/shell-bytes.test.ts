import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { execFileBytes } from "../shell.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5xoAAAAASUVORK5CYII=", "base64");
const options = { maxStdoutBytes: png.length, maxStderrBytes: 10, timeoutMs: 3_000 };
const tempDirs: string[] = [];

function pathForPid(): string {
  const dir = mkdtempSync(join(tmpdir(), "binary-command-"));
  tempDirs.push(dir);
  return join(dir, "pid");
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});

function nodeCommand(script: string, args: string[] = []) {
  return { command: process.execPath, args: ["-e", script, "--", ...args], env: {} };
}

const imageCommand = (over: boolean, pidFile: string) => nodeCommand(
  'const bytes = Buffer.from(process.argv[1], "base64");\n' +
  'const overflow = process.argv[2] === "true";\n' +
  'require("node:fs").writeFileSync(process.argv[3], String(process.pid));\n' +
  'process.stderr.write("diagnostic");\n' +
  'process.stdout.write(bytes.subarray(0, 8));\n' +
  'setImmediate(() => {\n' +
  '  process.stdout.write(bytes.subarray(8, 20));\n' +
  '  setImmediate(() => {\n' +
  '    process.stdout.write(bytes.subarray(20));\n' +
  '    if (overflow) { process.stdout.write(Buffer.of(255)); setInterval(() => {}, 1000); }\n' +
  '  });\n' +
  '});',
  [png.toString("base64"), String(over), pidFile],
);

function expectExited(pidFile: string): void {
  const pid = Number(readFileSync(pidFile, "utf8"));
  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
}

it("returns exact owned PNG bytes and kills at the first excess stdout byte", async () => {
  const completePid = pathForPid();
  const result = await execFileBytes(imageCommand(false, completePid), options);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.reason);
  expect(result.stdout).toEqual(new Uint8Array(png));
  expect(result.stdout.byteOffset).toBe(0);
  expect(result.stdout.buffer.byteLength).toBe(png.length);
  expect(Buffer.from(Buffer.from(result.stdout).toString("base64"), "base64")).toEqual(png);
  expectExited(completePid);

  const overflowPid = pathForPid();
  const started = performance.now();
  expect(await execFileBytes(imageCommand(true, overflowPid), options))
    .toEqual({ ok: false, reason: "output-limit", stream: "stdout" });
  expect(performance.now() - started).toBeLessThan(options.timeoutMs);
  expectExited(overflowPid);
});

it("passes literal argv, only supplied environment entries, and EOF on stdin", async () => {
  vi.stubEnv("BINARY_COMMAND_PARENT_VALUE", "private");
  vi.stubEnv("NODE_V8_COVERAGE", "binary-command-parent-coverage");
  const literal = "a b; $(echo shell) & %PATH%";
  const command = nodeCommand(
    'process.stdin.resume(); process.stdin.on("end", () => {\n' +
    '  process.stdout.write(JSON.stringify([process.argv[1], process.env]));\n' +
    '});',
    [literal],
  );
  const env = Object.assign(Object.create({ INHERITED_VALUE: "private" }), { FIXTURE_VALUE: "allowed" });
  const result = await execFileBytes({ ...command, env }, { ...options, maxStdoutBytes: 1024 });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.reason);
  expect(JSON.parse(new TextDecoder().decode(result.stdout))).toEqual([literal, { FIXTURE_VALUE: "allowed" }]);
});

it("enforces an independent stderr cap without returning partial stdout or diagnostics", async () => {
  const pidFile = pathForPid();
  const command = nodeCommand(
    'require("node:fs").writeFileSync(process.argv[1], String(process.pid));\n' +
    'process.stdout.write(Buffer.of(0, 255)); process.stderr.write("123"); setInterval(() => {}, 1000);',
    [pidFile],
  );
  expect(await execFileBytes(command, { ...options, maxStderrBytes: 2 }))
    .toEqual({ ok: false, reason: "output-limit", stream: "stderr" });
  expectExited(pidFile);
});

it("distinguishes a missing command from a bad working directory and a nonzero exit", async () => {
  const missing = join(tmpdir(), "jini-fixture-missing-command");
  expect(await execFileBytes({ command: missing, args: [], env: {} }, options))
    .toEqual({ ok: false, reason: "missing-binary" });
  expect(await execFileBytes({ ...nodeCommand(""), cwd: missing }, options))
    .toEqual({ ok: false, reason: "spawn-failed" });
  expect(await execFileBytes(nodeCommand('process.stdout.write("private"); process.exitCode = 7;'), options))
    .toEqual({ ok: false, reason: "exit", code: 7, signal: null });
});

it("validates caps and deadline before launch and respects pre-abort", async () => {
  const pidFile = pathForPid();
  const command = imageCommand(false, pidFile);
  await expect(execFileBytes(command, { ...options, maxStdoutBytes: -1 })).rejects.toThrow(RangeError);
  await expect(execFileBytes(command, { ...options, maxStderrBytes: 2.5 })).rejects.toThrow(RangeError);
  await expect(execFileBytes(command, { ...options, timeoutMs: 2_147_483_648 })).rejects.toThrow(RangeError);
  expect(await execFileBytes(command, { ...options, signal: AbortSignal.abort() }))
    .toEqual({ ok: false, reason: "aborted" });
  expect(() => readFileSync(pidFile)).toThrow(expect.objectContaining({ code: "ENOENT" }));
});

it("kills an idle child on abort and confirms its exit before returning", async () => {
  const pidFile = pathForPid();
  const command = nodeCommand(
    'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);',
    [pidFile],
  );
  const controller = new AbortController();
  const running = execFileBytes(command, { ...options, signal: controller.signal });
  try {
    await vi.waitFor(() => expect(Number(readFileSync(pidFile, "utf8"))).toBeGreaterThan(0));
  } finally {
    controller.abort();
  }
  expect(await running).toEqual({ ok: false, reason: "aborted" });
  expectExited(pidFile);
});

it("closes the owned pipes at the deadline when a descendant holds them open", async () => {
  const childPidFile = pathForPid();
  const descendantPidFile = pathForPid();
  const command = nodeCommand(
    'const fs = require("node:fs");\n' +
    'const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"],\n' +
    '  { stdio: ["ignore", process.stdout, process.stderr] });\n' +
    'fs.writeFileSync(process.argv[1], String(process.pid));\n' +
    'fs.writeFileSync(process.argv[2], String(child.pid));\n' +
    'child.unref();',
    [childPidFile, descendantPidFile],
  );
  const started = performance.now();
  try {
    expect(await execFileBytes(command, { ...options, timeoutMs: 800 })).toEqual({ ok: false, reason: "timeout" });
    expect(performance.now() - started).toBeLessThan(3_000);
    expectExited(childPidFile);
  } finally {
    process.kill(Number(readFileSync(descendantPidFile, "utf8")), "SIGKILL");
  }
});
