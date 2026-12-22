import type { ProcessPrivateMemory } from "@jini-ai/core/contracts/site/platform-process";

/**
 * JavaScript-for-Automation source for `osascript`: asks the kernel (`proc_pid_rusage`, flavor 0) for
 * each PID argument. `ri_phys_footprint` is the 8 bytes at offset 72, printed as base64 because the
 * bridge cannot read a 64-bit integer out of a buffer; `-` marks a PID the kernel refused.
 */
export const DARWIN_FOOTPRINT_SCRIPT = `function run(argv) {
  ObjC.import('Foundation');
  ObjC.bindFunction('proc_pid_rusage', ['int', ['int', 'int', 'void *']]);
  return argv.map(function (pid) {
    var info = $.NSMutableData.dataWithLength(96);
    if ($.proc_pid_rusage(Number(pid), 0, info.mutableBytes) !== 0) return pid + ' -';
    return pid + ' ' + ObjC.unwrap(info.subdataWithRange($.NSMakeRange(72, 8)).base64EncodedStringWithOptions(0));
  }).join('\\n');
}`;

/** One little-endian uint64 in base64; anything else, or an unsafe integer, stays unknown. O(1). */
function footprintBytes({ text }: { text: string }, _options = {}): number | null {
  if (!/^[A-Za-z0-9+/]{11}=$/.test(text)) return null;
  const bytes = Number(Buffer.from(text, "base64").readBigUInt64LE(0));
  return Number.isSafeInteger(bytes) ? bytes : null;
}

/** Decode the script's `pid value` lines for the requested PIDs. O(text length + p) space/time. */
export function darwinFootprintReadings({ text, pids }: { text: string; pids: readonly number[] }, _options = {}): ProcessPrivateMemory['readings'] {
  const readings = new Map<number, number | null>();
  for (const line of text.split(/\r?\n/)) {
    const row = /^(\d+) (\S+)$/.exec(line.trim());
    if (row) readings.set(Number(row[1]), footprintBytes({ text: row[2]! }));
  }
  return pids.map((pid) => ({ pid, bytes: readings.get(pid) ?? null }));
}
