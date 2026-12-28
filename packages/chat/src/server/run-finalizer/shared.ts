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
export function assistantRunFinalizerFor(required: AssistantRunFinalizerOptions, _optional = {}): AssistantRunFinalizer {
  const existing = sharedFinalizers.get(required.ledger);
  if (existing) {
    // Serving composition can install host ports after other callers started using the ledger.
    if (required.recoveryDaemon) existing.options.recoveryDaemon = required.recoveryDaemon;
    if (required.onBecameIdle) existing.options.onBecameIdle = required.onBecameIdle;
    if (required.onAttemptEnded) existing.options.onAttemptEnded = required.onAttemptEnded;
    if (required.admit) existing.options.admit = required.admit;
    if (required.reporter) existing.options.reporter = required.reporter;
    return existing.finalizer;
  }
  const options = { ...required };
  const finalizer = createAssistantRunFinalizer(options, {});
  sharedFinalizers.set(required.ledger, { finalizer, options });
  return finalizer;
}
