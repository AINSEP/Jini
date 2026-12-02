import type { ActiveTask, CopyLeaseState } from './download-types.js';

/**
 * The in-process bookkeeping a managed-download engine needs: in-flight tasks (for
 * de-duplicating concurrent requests for the same identity), the identity currently
 * owning each target, and copy-and-clear leases. Owning it as an instance lets a host
 * run isolated download engines (one per tenant/test) instead of one hidden module map.
 */
export type ManagedDownloadRegistry = {
  /** In-flight downloads keyed by `activeKey(target)` (target + payload identity). */
  readonly tasks: Map<string, ActiveTask>;
  /** `targetActiveKey(target)` → the `activeKey` currently downloading into it. */
  readonly targets: Map<string, string>;
  /** Outstanding copy-and-clear leases keyed by `targetActiveKey(target)`. */
  readonly copyLeases: Map<string, CopyLeaseState>;
};

export function createManagedDownloadRegistry(): ManagedDownloadRegistry {
  return { tasks: new Map(), targets: new Map(), copyLeases: new Map() };
}

/**
 * The registry the module-level `managedDownload`/`downloadCopyAndClear`/`removeManagedDownload`
 * share when no `{ registry }` is passed — they must share one, because remove refuses a target
 * that a concurrent download owns. Pass your own `createManagedDownloadRegistry()` to isolate.
 */
export const defaultManagedDownloadRegistry: ManagedDownloadRegistry = createManagedDownloadRegistry();
