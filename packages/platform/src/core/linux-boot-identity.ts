import fs from "node:fs";
import type { BootIdentity } from "@jini-ai/core/contracts/runtime";

export function linuxBootIdentity(): BootIdentity | null {
  const id = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  const startedAtMs = Number(/^btime (\d+)$/m.exec(fs.readFileSync("/proc/stat", "utf8"))?.[1]) * 1000;
  return id && Number.isFinite(startedAtMs) ? { id, startedAtMs } : null;
}
