import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { isProcessAlive as platformAlive } from "@jini-ai/platform/process";
import { expect, it } from "vitest";
import { isProcessAlive } from "../daemon-registry.js";
import { createChildProcessInspection } from "../supervision/child-process-inspection.js";

it("distinguishes an exited child awaiting collection from a running daemon", async () => {
  const inspection = createChildProcessInspection({ runPs: () => { throw new Error("unexpected ps"); } });
  const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
  const exited = once(child, "exit");
  const pid = child.pid!;
  expect(platformAlive(process.pid)).toBe(true);
  expect(isProcessAlive({ pid: process.pid })).toBe(true);
  expect(inspection.isProcessAlive({ pid: process.pid })).toBe(true);
  if (process.platform === "linux") {
    // Keep libuv from collecting this child until all three probes have seen the same OS state.
    const wait = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + 3000;
    const status = () => readFileSync(`/proc/${pid}/status`, "utf8");
    while (!status().includes("State:\tZ") && Date.now() < deadline) Atomics.wait(wait, 0, 0, 5);
    expect(status()).toContain("State:\tZ");
    expect.soft(platformAlive(pid)).toBe(false);
    expect.soft(isProcessAlive({ pid })).toBe(false);
    expect.soft(inspection.isProcessAlive({ pid })).toBe(false);
  }
  expect(await exited).toEqual([0, null]);
  expect(platformAlive(pid)).toBe(false);
  expect(isProcessAlive({ pid })).toBe(false);
  expect(inspection.isProcessAlive({ pid })).toBe(false);
});
