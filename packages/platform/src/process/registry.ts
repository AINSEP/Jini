import { constants } from "node:os";
import type { ChildProcess } from "node:child_process";
import { createConsoleLogger } from "@jini-ai/core/primitives/logger";
import { createProviderRegistry } from "@jini-ai/core/provider-registry";

export const QUIT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
export interface StopOptions { graceMs?: number }
export interface Lifetime {
  stop(options?: StopOptions): Promise<void>;
  force(): void;
}

// Different packages can load different copies of platform in the same Node process.
const key = Symbol.for("@jini-ai/platform/process/children/v1");
interface Registry {
  live: Map<ChildProcess, Lifetime>;
  dispose(): void;
}
const host = process as NodeJS.Process & { [key]?: Registry };

function createRegistry(): Registry {
  const live = new Map<ChildProcess, Lifetime>();
  let shuttingDown = false;
  const listeners = createProviderRegistry({ contract: "process-quit-signal" }, {
    seed: QUIT_SIGNALS.map(signal => ({ id: signal.toLowerCase(), provider: { signal, onSignal: onQuit(signal) } })),
  });
  function onQuit(signal: typeof QUIT_SIGNALS[number]): () => void {
    return () => {
      // Respect an application's own quit deadline (in particular Chromium's).
      const ownsExit = process.listenerCount(signal) === 1;
      if (shuttingDown) return;
      shuttingDown = true;
      void stopAll().finally(() => {
        shuttingDown = false;
        if (ownsExit) process.exit(128 + constants.signals[signal]);
      });
    };
  }
  for (const { provider: { signal, onSignal } } of listeners.list()) process.on(signal, onSignal);
  function onExit() {
    // No timers or promises can complete during 'exit'.
    for (const lifetime of live.values()) {
      try { lifetime.force(); }
      catch (error) { process.emitWarning(String(error)); }
    }
  }
  process.on("exit", onExit);
  return { live, dispose() {
    for (const { provider: { signal, onSignal } } of listeners.list()) process.off(signal, onSignal);
    process.off("exit", onExit);
  } };
}

export function register(child: ChildProcess, lifetime: Lifetime): () => void {
  const registry = host[key] ??= createRegistry();
  registry.live.set(child, lifetime);
  return () => {
    if (!registry.live.delete(child) || registry.live.size) return;
    registry.dispose();
    delete host[key];
  };
}

/** Start all stops in the current turn. A failure never prevents another child's shutdown. */
export async function stopAll(options: StopOptions = {}): Promise<void> {
  const live = host[key]?.live;
  if (!live) return;
  await Promise.all(Array.from(live.values(), lifetime => lifetime.stop(options).catch(error => {
    createConsoleLogger({ prefix: "" }).warn({ message: "Could not stop a registered child" }, { error });
  })));
}

/** Cancel an owned launch while retaining the host's existing ChildProcess interface. */
export function stopLaunchedChild({ child }: { child: ChildProcess }, options: StopOptions = {}): Promise<void> | undefined {
  return host[key]?.live.get(child)?.stop(options);
}
