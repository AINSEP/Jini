import type { RuntimeLockHold } from '@jini-ai/core/contracts/agents';

/** Phase 14: starts a `runtimeLock` def's handoff watcher once a live process exists to consume the locked side effect — a no-op when the def declared no `waitForHandoff`. Deliberately not awaited; see `RuntimeLockHold.waitForHandoff`'s own doc. */
export function armHandoffWatcher({ runtimeLockHold, handoffInput, release }: { readonly runtimeLockHold: RuntimeLockHold | undefined; readonly handoffInput: { readonly logFilePath: string | undefined; readonly model: string | undefined; readonly processExited: AbortSignal }; readonly release: () => void }, _optional: Record<string, never> = {}
): void {
  if (!runtimeLockHold?.waitForHandoff) return;
  void runtimeLockHold.waitForHandoff(handoffInput).then(release, release);
}
