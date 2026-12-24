/** Probe timeouts that do not count the time a check spends waiting for the process slot. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { withModelProbeTimeout as withTimeout, type ProbeClock } from './core/model-discovery-shared.js';

const enclosingClocks = new AsyncLocalStorage<readonly ProbeClock[]>();

/** `withModelProbeTimeout`, with a clock the probe scheduler can pause. Parent aborts still apply while paused. */
export function withModelProbeTimeout<T>(
  { work, timeoutMs }: { work: (signal: AbortSignal) => Promise<T>; timeoutMs: number },
  { parent }: { parent?: AbortSignal | undefined } = {},
): Promise<T> {
  const enclosing = enclosingClocks.getStore() ?? [];
  let clock: ProbeClock;
  return withTimeout(
    { timeoutMs, work: signal => enclosingClocks.run([...enclosing, clock], () => work(signal)) },
    { parent, onClock: value => { clock = value; } },
  );
}

/** Stop every enclosing probe timeout; the returned call restarts them, once. */
export function pauseProbeClocks(): () => void {
  const clocks = enclosingClocks.getStore() ?? [];
  for (const clock of clocks) clock.pause();
  let paused = true;
  return () => {
    if (!paused) return;
    paused = false;
    for (const clock of clocks) clock.resume();
  };
}
