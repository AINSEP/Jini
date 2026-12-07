import type { IdleTurnControl } from "./idle-turn.js";
import type { KyselyKernel } from "./port.js";

/** Private access to the kernel's scope checks; public transactions retain their join semantics. */
interface OwnedTransactionControl {
  assertAvailable(): void;
  /** `onSettled` runs after commit/rollback but before the turn lock is released. */
  transaction<T>(work: () => Promise<T>, optional?: { onSettled?: () => void }): Promise<T>;
}

// Both controls belong to the same kernel and must follow each wrapper together.
const controls = new WeakMap<KyselyKernel<unknown>, { ownedTransaction: OwnedTransactionControl; idleTurn: IdleTurnControl }>();

/** Records the paired controls of a kernel built by buildKernel. */
export function registerKernelControls({ kernel, ...control }: {
  kernel: KyselyKernel<unknown>; ownedTransaction: OwnedTransactionControl; idleTurn: IdleTurnControl;
}, _optional: Record<string, never> = {}): void {
  controls.set(kernel, control);
}

/** Schema-scoped and owned-connection wrappers share their source's controls. */
export function inheritKernelControls({ from, to }: { from: KyselyKernel<unknown>; to: KyselyKernel<unknown> }, _optional: Record<string, never> = {}): void {
  const control = controls.get(from);
  if (control !== undefined) controls.set(to, control);
}

/** An unknown kernel has no idle-turn admission; withIdleTurn retains its unsupported refusal. */
export function idleTurnControlOf({ kernel }: { kernel: KyselyKernel<unknown> }): IdleTurnControl | undefined {
  return controls.get(kernel)?.idleTurn;
}

/** Refuse unknown kernels rather than promising atomicity over an executor we do not own. */
export function ownedTransactionOf({ kernel }: { kernel: KyselyKernel<unknown> }, _optional: {} = {}): OwnedTransactionControl {
  const control = controls.get(kernel)?.ownedTransaction;
  if (control === undefined) throw new Error("an owned transaction requires a kernel built by buildKernel");
  return control;
}

/** Start and commit an independent unit of work. Refuse instead of joining ambient or raw host transactions. */
export function withOwnedKernelTransaction<T, DB>({ kernel, work }: {
  kernel: KyselyKernel<DB>; work: () => Promise<T>;
}): Promise<T> {
  return ownedTransactionOf({ kernel: kernel as unknown as KyselyKernel<unknown> }).transaction(work);
}
