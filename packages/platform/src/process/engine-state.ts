/** Use one clock for all timestamps. Progress includes engine events and CPU growth
 * reported by watchEngineLiveness. A missing probe is not evidence of exit. */
export function engineLiveness({
  now, startedAt, lastEventAt, lastProgressAt, exited, silenceMs,
}: {
  now: number;
  startedAt: number;
  lastEventAt?: number;
  lastProgressAt?: number;
  exited: boolean;
  silenceMs: number;
}): "starting" | "alive" | "silent" | "gone" {
  if (exited) return "gone";
  const latest = Math.max(lastEventAt ?? -Infinity, lastProgressAt ?? -Infinity);
  if (now - Math.max(startedAt, latest) >= silenceMs) return "silent";
  return latest >= startedAt ? "alive" : "starting";
}
