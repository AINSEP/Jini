import { AsyncLocalStorage } from 'node:async_hooks';

/** The queue only keys on a run's record, so it needs nothing from the record's own type. */
type RunKey = object;

interface EmitScope {
  record?: RunKey;
  completion?: Promise<unknown>;
}

const currentEmit = new AsyncLocalStorage<EmitScope>();

/** An append cannot await the drain that waits for that append. The enclosing emit
 * takes responsibility for waiting for completion and propagating any write failure. */
export function finishInsideEmit(record: RunKey, finish: () => Promise<unknown>): boolean {
  const scope = currentEmit.getStore();
  if (scope?.record !== record) return false;
  scope.completion ??= currentEmit.exit(finish);
  return true;
}

/**
 * One queue per run for emits whose data is prepared before it is logged (the tool-result media
 * offload, which waits on a store write). It exists for two orderings the event log must keep:
 *
 * - **Emit order.** A slow save must not let a later event (from the stdout parser or the tool
 *   bridge) be logged first, so a run's prepared emits run one at a time, in call order.
 * - **'end' is last.** `finish()` waits for the emits already queued, for at most `settleBoundMs`, so
 *   a tool result whose screenshot is still being saved is logged before 'end' and not dropped. Then
 *   it seals the queue: an emit that has not started appending by then is refused (and its stored
 *   objects deleted by the caller), and the one append already in flight is awaited, so nothing can
 *   land after 'end'. A bound is needed because a store that hangs must not hold a run open forever.
 */
export interface RunEmitQueue {
  /** Runs `task` after every emit queued before it for `record` has settled. */
  enqueue<T>(record: RunKey, task: () => Promise<T>): Promise<T>;
  /** Resolves once every emit queued so far for `record` has settled, or after `settleBoundMs`. */
  settle(record: RunKey): Promise<void>;
  /**
   * `settle`, then refuses every queued emit that has not started appending, and waits for the one
   * that has. Returns the function that lifts the seal once 'end' is logged or has failed to log.
   */
  seal(record: RunKey): Promise<() => void>;
  /** Whether `record` is sealed: an emit that reaches this point is refused instead of appended. */
  isSealed(record: RunKey): boolean;
  /** Starts `append`, marking it as the append `seal` must wait for. Call only after checking `isSealed`. */
  appending<T>(record: RunKey, append: () => Promise<T>): Promise<T>;
}

/**
 * @param settleBoundMs - How long `settle` and `seal` wait for queued emits. The media offload passes
 * its put timeout: one save finishes or gives up within it.
 * @complexity O(1) per call; one timer per `settle` while emits are pending.
 */
export function createRunEmitQueue({ settleBoundMs }: { readonly settleBoundMs: number }, _optional: Record<string, never> = {}): RunEmitQueue {
  const tails = new WeakMap<RunKey, Promise<unknown>>();
  const inFlightAppends = new WeakMap<RunKey, Promise<unknown>>();
  const sealed = new WeakSet<RunKey>();
  async function settle(record: RunKey): Promise<void> {
    const tail = tails.get(record);
    if (tail === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<void>((resolve) => { timer = setTimeout(resolve, settleBoundMs); });
    // The tail's own rejection belongs to its emit's caller; waiting only needs it to settle.
    await Promise.race([Promise.allSettled([tail]), bound]);
    clearTimeout(timer);
  }
  return {
    enqueue(record, task) {
      // Begin an idle queue immediately so an approval request cannot overtake its wait event.
      const tail = tails.get(record);
      const scope: EmitScope = { record };
      const run = () => currentEmit.run(scope, task);
      const next = tail ? tail.then(run, run) : run();
      tails.set(record, next);
      // The queue tracks only the write. Its caller also waits for any nested finish.
      return next.finally(async () => {
        delete scope.record;
        if (tails.get(record) === next) tails.delete(record);
        await scope.completion;
        delete scope.completion;
      });
    },
    settle,
    async seal(record) {
      await settle(record);
      sealed.add(record);
      // A failed append is its emit's caller's to report; 'end' only has to come after it.
      await Promise.allSettled([inFlightAppends.get(record)]);
      return () => { sealed.delete(record); };
    },
    isSealed: (record) => sealed.has(record),
    appending(record, append) {
      const pending = append();
      inFlightAppends.set(record, pending);
      return pending;
    },
  };
}
