import type { ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';
import type { ProcessUsage } from '@jini-ai/core/contracts/site/platform-process';
import type { ProcessWatchHost } from './process-watch.js';

type AgentUsage = Pick<ProcessUsage, 'pid' | 'rssBytes' | 'cpuSeconds'>;
export type ReadAgentProcesses = () => Promise<readonly AgentUsage[]>;

function coreShare(cpu: number, previous: number | undefined, seconds: number): number | null {
  return previous !== undefined && cpu >= previous && seconds > 0 ? (cpu - previous) / seconds : null;
}

/** Keeps only the last census of the host's registered agents. A failed probe has no observations. */
export function createAgentProcessSampler({ read, signals, host, safely }: {
  read: ReadAgentProcesses;
  signals: ObservabilitySignalSink;
  host: Pick<ProcessWatchHost, 'now' | 'monotonicNow'>;
  safely: (work: () => void) => void;
}) {
  let stopped = false;
  let pending = false;
  let previousAt: number | undefined;
  let previous = new Map<number, number>();

  function record(rows: readonly AgentUsage[]): void {
    const at = host.now();
    const monotonic = host.monotonicNow();
    const elapsed = previousAt === undefined ? 0 : (monotonic - previousAt) / 1_000;
    const current = new Map<number, number>();
    for (const process of rows) {
      const { pid, rssBytes, cpuSeconds } = process;
      current.set(pid, cpuSeconds);
      const cpuCores = coreShare(cpuSeconds, previous.get(pid), elapsed);
      safely(() => { signals.record({ kind: 'resource_sample', at, role: 'cli-child', pid, rss: rssBytes,
        heapUsed: null, external: null, arrayBuffers: null, cpuCores }); });
    }
    previous = current;
    previousAt = monotonic;
  }

  function sample(): void {
    // Never start another census while one is in flight or write its result after close.
    if (pending || stopped) return;
    pending = true;
    void Promise.resolve().then(read).then(rows => {
      if (!stopped) record(rows);
    }).catch(error => {
      if (!stopped) safely(() => { throw error; });
    }).finally(() => { pending = false; });
  }

  return { sample, stop: () => { stopped = true; } };
}
