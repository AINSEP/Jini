/** Processor use is what was spent since the previous reading, as a share of one core.
 *
 * `null` when no time has passed. Each reader keeps its own previous reading. */
export function createCpuShareReader({ host }: {
  readonly host: {
    readonly cpuUsage: () => { user: number; system: number };
    readonly monotonicNow: () => number;
  };
}): () => number | null {
  const spent = () => {
    const { user, system } = host.cpuUsage();
    return { micros: user + system, at: host.monotonicNow() };
  };
  let previous = spent();
  return () => {
    const current = spent();
    const elapsed = current.at - previous.at;
    const cpuCores = elapsed > 0 ? (current.micros - previous.micros) / 1_000 / elapsed : null;
    previous = current;
    return cpuCores;
  };
}
