import type { RunFinalizerLedger } from "./ports.js";

import type { RunDaemonClient } from "./ports.js";
import { createAssistantRunFinalizer, type AssistantRunFinalizer, type AssistantRunFinalizerOptions } from "./factory.js";

/**
 * @file The one run finalizer of a chat ledger. Every composition module that needs the
 * finalizer asks here with its ledger, so the routes, the daemon proxy and the idle check all
 * reach the same coordinator.
 */

// Chat routes and the daemon proxy meet on the same ledger instance. Sharing this coordinator
// avoids a browser-triggered recovery creating an independent boot/finalization engine.
type SharedFinalizer = {
  readonly finalizer: AssistantRunFinalizer;
  readonly options: Omit<AssistantRunFinalizerOptions, "recoveryDaemon" | "onBecameIdle" | "onAttemptEnded" | "admit" | "reporter"> & { admit?: AssistantRunFinalizerOptions["admit"];
    onBecameIdle?: () => void; reporter?: AssistantRunFinalizerOptions["reporter"];
    recoveryDaemon?: RunDaemonClient; onAttemptEnded?: AssistantRunFinalizerOptions["onAttemptEnded"];
  };
};
const sharedFinalizers = new WeakMap<RunFinalizerLedger, SharedFinalizer>();
// Serving composition can install host ports after other callers started using the ledger.
function installHostPorts(options: SharedFinalizer["options"], required: AssistantRunFinalizerOptions): void {
  if (required.recoveryDaemon) options.recoveryDaemon = required.recoveryDaemon;
  if (required.onBecameIdle) options.onBecameIdle = required.onBecameIdle;
  if (required.onAttemptEnded) options.onAttemptEnded = required.onAttemptEnded;
  if (required.admit) options.admit = required.admit;
  if (required.reporter) options.reporter = required.reporter;
}

export function assistantRunFinalizerFor(required: AssistantRunFinalizerOptions, _optional = {}): AssistantRunFinalizer {
  const existing = sharedFinalizers.get(required.ledger);
  if (existing) {
    installHostPorts(existing.options, required);
    return existing.finalizer;
  }
  const options = { ...required };
  const finalizer = createAssistantRunFinalizer(options, {});
  sharedFinalizers.set(required.ledger, { finalizer, options });
  return finalizer;
}
