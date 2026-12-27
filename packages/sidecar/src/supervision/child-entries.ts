/**
 * Map-compatible live child entries: an unexpected exit removes only the current handle.
 * Deliberate closes remain the host's responsibility; stale exits cannot clear a replacement.
 */

const MAX_RECORDED_EXITS = 1024;

/** How a site's child exited: the `code` and `signal` of Node's own child `exit` event. */
interface ChildExit {
  code: number | null;
  signal: string | null;
}

/** The slice of a the host's server handle this module reads. `onExit` is optional: see `set`. */
interface ObservedServer {
  onExit?: (required: { listener: (exit: ChildExit) => void }, optional?: Record<string, never>) => void;
}

/** The least a stored entry carries. The caller's real entry type (the server handle's `port` and
 *  `pid`, the site's window) passes through as `E`. */
interface ChildEntry {
  server: ObservedServer;
}

/** {@link createChildEntries}'s dependencies. */
interface ChildEntriesRequired<E extends ChildEntry> {
  onUnexpectedExit: (input: { key: string; exit: ChildExit; entry: E }) => void;
}

/** What {@link createChildEntries} returns: `Map<key, E>`'s surface plus {@link lastExitOf}. */
interface ChildEntries<E extends ChildEntry> {
  set(key: string, entry: E): ChildEntries<E>;
  delete(key: string): boolean;
  get(key: string): E | undefined;
  has(key: string): boolean;
  values(): MapIterator<E>;
  readonly size: number;
  lastExitOf({ key }: { key: string }, optional?: Record<string, never>): ChildExit | null;
}

/** Create an independent live-entry store. The host handles unexpected-exit reporting and
 * registry cleanup using the exiting entry's pid, preserving any draining predecessor's row.
 * @returns Map-compatible entries plus lastExitOf. @complexity O(1) construction. */
function createChildEntries<E extends ChildEntry>(deps: ChildEntriesRequired<E>, _optional: Record<string, never> = {}): ChildEntries<E> {
  return new ChildEntriesStore(deps);
}

class ChildEntriesStore<E extends ChildEntry> implements ChildEntries<E> {
  /** Live entries only. */
  private readonly live = new Map<string, E>();
  /** Why the last child died. */
  private readonly exits = new Map<string, ChildExit>();

  constructor(private readonly deps: ChildEntriesRequired<E>) {}

  /** Ignore stale exits after deliberate deletion or replacement; entry identity protects the
   * healthy replacement even when it uses the same key. @complexity O(1). */
  private handleExit({ key, entry, exit }: { key: string; entry: E; exit: ChildExit }, _optional: Record<string, never> = {}): void {
    if (this.live.get(key) !== entry) return;
    this.live.delete(key);
    this.exits.set(key, exit);
    if (this.exits.size > MAX_RECORDED_EXITS) {
      const oldest = this.exits.keys().next();
      if (!oldest.done) this.exits.delete(oldest.value);
    }
    this.deps.onUnexpectedExit({ key, exit, entry });
  }

  /** Store and observe a handle. Optional onExit permits minimal host/test handles.
   * @complexity O(1). */
  set(key: string, entry: E): ChildEntries<E> {
    this.live.set(key, entry);
    // A previous crash at this path is no longer the current answer about it.
    this.exits.delete(key);
    if (typeof entry?.server?.onExit === "function") {
      entry.server.onExit({ listener: (exit) => this.handleExit({ key, entry, exit }) });
    }
    return this;
  }

  /** Deliberate close: remove identity before stop so its exit listener does nothing. O(1). */
  delete(key: string): boolean {
    this.exits.delete(key);
    return this.live.delete(key);
  }

  /** @complexity O(1). */
  get(key: string): E | undefined {
    return this.live.get(key);
  }

  /** @complexity O(1). */
  has(key: string): boolean {
    return this.live.has(key);
  }

  /** @complexity O(1). */
  values(): MapIterator<E> {
    return this.live.values();
  }

  /** @complexity O(1). */
  get size(): number {
    return this.live.size;
  }

  /** Recent unattended exit, or null. Restart and deliberate deletion clear this history. O(1). */
  lastExitOf({ key }: { key: string }, _optional: Record<string, never> = {}): ChildExit | null {
    return this.exits.get(key) ?? null;
  }
}

export { createChildEntries };
export type { ChildExit, ChildEntry, ChildEntries, ChildEntriesRequired, ObservedServer };
