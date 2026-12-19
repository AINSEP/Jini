import { constants } from "node:os";
import type { ChildProcess } from "node:child_process";

export const QUIT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
export interface StopOptions { graceMs?: number }
export interface Lifetime {
  stop(options?: StopOptions): Promise<void>;
  force(): void;
}

// Different packages can load different copies of platform in the same Node process.
const key = Symbol.for("@jini-ai/platform/process/children/v1");
type Registry = Map<ChildProcess, Lifetime>;
const host = process as NodeJS.Process & { [key]?: Registry };

function createRegistry(): Registry {
  const live: Registry = new Map();
  let shuttingDown = false;
  for (const signal of QUIT_SIGNALS) {
    process.on(signal, () => {
      // Respect an application's own quit deadline (in particular Chromium's).
      const ownsExit = process.listenerCount(signal) === 1;
      if (shuttingDown) return;
      shuttingDown = true;
      void stopAll().finally(() => {
        shuttingDown = false;
        if (ownsExit) process.exit(128 + constants.signals[signal]);
      });
    });
  }
  process.on("exit", () => {
    // No timers or promises can complete during 'exit'.
    for (const lifetime of live.values()) {
      try { lifetime.force(); }
      catch (error) { process.emitWarning(String(error)); }
    }
  });
  return live;
}

export function register(child: ChildProcess, lifetime: Lifetime): () => void {
  const live = host[key] ??= createRegistry();
  live.set(child, lifetime);
  return () => live.delete(child);
}

/** Start all stops in the current turn. A failure never prevents another child's shutdown. */
export async function stopAll(options: StopOptions = {}): Promise<void> {
  const live = host[key];
  if (!live) return;
  await Promise.all(Array.from(live.values(), lifetime => lifetime.stop(options).catch(error => {
    process.emitWarning(String(error));
  })));
}

/** Cancel an owned launch while retaining the host's existing ChildProcess interface. */
export function stopLaunchedChild({ child }: { child: ChildProcess }, options: StopOptions = {}): Promise<void> | undefined {
  return host[key]?.get(child)?.stop(options);
}
