import { traceIdsFromTraceparent, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { redactSecrets } from '@jini-ai/core/redaction';

type Recorder = Pick<ObservabilityPort, 'recordFinished' | 'activeTraceparent'>;

function current(port: Recorder): string | undefined {
  try {
    const traceparent = port.activeTraceparent?.();
    return traceIdsFromTraceparent({ traceparent }) ? traceparent : undefined;
  } catch { return undefined; }
}

/** Use around a spawn that already owns its streams. Pass its bounded stderr at close.
 * A reusable child must receive context with each request instead of inheriting this parent. */
export function startProcessTrace({ port, label }: { port: Recorder | undefined; label: 'helper' | 'agent' | 'mcp' },
  { reusable = false }: { reusable?: boolean } = {}) {
  if (!port) return undefined;
  const startedAt = Date.now();
  const traceparent = reusable ? undefined : current(port);
  let ended = false;
  return {
    traceparent,
    finish({ started, code, signal, stoppedBy, stderr, secrets }: {
      started: boolean; code: number | null; signal: string | null; stoppedBy: 'host' | 'timeout' | 'self';
      stderr?: string; secrets?: readonly (string | undefined)[];
    }) {
      if (ended) return;
      ended = true;
      try {
        const failed = !started || code !== 0 || stoppedBy !== 'self';
        const tail = stderr && redactSecrets({ input: stderr.slice(-8192) }, { exactSecrets: secrets ?? [], redactCards: true }).slice(-512);
        const outcome = stoppedBy === 'timeout' ? 'limited' : stoppedBy === 'host' ? 'cancelled' : failed ? 'failed' : 'succeeded';
        const name = label === 'agent' || label === 'mcp' ? label : 'helper';
        const result = port.recordFinished?.({
          kind: 'process', name, startedAt, durationMs: Math.max(0, Date.now() - startedAt), outcome, failed,
          ...(traceparent && { traceparent }), attributes: {
            started: Number(started), stoppedBy, ...(code !== null && { exitCode: code }),
            ...(signal && { signal }), ...(tail && { stderr: tail }),
          },
        });
        void Promise.resolve(result).catch(() => {});
      } catch { /* The child owns its result. */ }
    },
  };
}
