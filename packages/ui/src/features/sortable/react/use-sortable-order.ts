/**
 * @file A saved order, read once through a host port and written back one command at a time, in
 * the same shape as Jini's site-list prefs port. Where it is stored is the host's choice.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSerialWrites } from '../../panel-kit/hooks/use-serial-writes.hooks.js';
import { emptySortableOrder, parseSortableOrder, type SortableCommand, type SortableOrder } from '../index.js';

export interface SortableOrderPort {
  load(): Promise<unknown>;
  /**
   * Saves `next`. `command` is the move that produced it, for a store that replays commands (an
   * agent-facing command registry) rather than storing the whole order. A store that saves
   * synchronously may return nothing.
   */
  save(required: { next: SortableOrder; command: SortableCommand }, optional?: Record<string, never>): Promise<void> | void;
  /** Tells the hook the stored order changed elsewhere (an agent, another window). Returns an unsubscribe. */
  subscribe?(listener: () => void): () => void;
}

type DescribeError = (required: { error: unknown }) => string;

export interface UseSortableOrderOptions {
  describeError?: DescribeError | undefined;
  /** A synchronous read of the stored order. Given one, `ready` starts true and the first render shows it. */
  seed?: (() => unknown) | undefined;
  /** Start a save in the same turn when none is in flight, for a store that saves synchronously. */
  immediateFirstSave?: boolean | undefined;
}

export interface SortableOrderController {
  order: SortableOrder;
  /** False until the stored order arrives, so nothing reorders under the person. */
  ready: boolean;
  onOrderChange(next: SortableOrder, info: { command: SortableCommand }): void;
  loadError: string | null;
  saveError: string | null;
}

const describeLoadFailure: DescribeError = () => 'Could not read the saved order. Reordering will not be saved until the order can be read.';
const describeSaveFailure: DescribeError = () => 'Could not save the order. The saved order will be loaded again.';

function initialOrder(seed: (() => unknown) | undefined, describeError: DescribeError) {
  if (seed === undefined) return { order: emptySortableOrder(), ready: false, loadError: null };
  try {
    return { order: parseSortableOrder({ stored: seed() }), ready: true, loadError: null };
  } catch (error) {
    return { order: emptySortableOrder(), ready: true, loadError: describeError({ error }) };
  }
}

function startSave(save: () => Promise<void> | void): Promise<void> | null {
  try {
    const result = save();
    return result === undefined ? null : Promise.resolve(result);
  } catch (error) {
    return Promise.reject(error);
  }
}

/** Reads through the port; reads that finish out of order or while a save is pending are dropped. */
function useLoad(port: SortableOrderPort, describeError: DescribeError, initial: ReturnType<typeof initialOrder>) {
  const [order, setOrder] = useState<SortableOrder>(initial.order);
  const [ready, setReady] = useState(initial.ready);
  const [loadError, setLoadError] = useState<string | null>(initial.loadError);
  const pending = useRef(0);
  const needsReload = useRef(false);
  const revision = useRef(0);
  const reload = useCallback(() => {
    if (pending.current > 0) { needsReload.current = true; return; }
    const current = ++revision.current;
    port.load().then(
      (stored) => { if (current === revision.current && pending.current === 0) { setOrder(parseSortableOrder({ stored })); setLoadError(null); setReady(true); } },
      (error: unknown) => { if (current === revision.current) { setLoadError(describeError({ error })); setReady(true); } },
    );
  }, [port, describeError]);
  return { order, setOrder, ready, loadError, reload, pending, needsReload, revision };
}

/**
 * Applies a change at once and saves it behind the previous save, so quick moves land in order.
 * Outside changes reload the order, except while a save is pending; one reload follows the last
 * save instead. A failed save reloads the stored order. After a failed first read nothing is saved,
 * so the defaults on screen never overwrite the person's real order.
 * @complexity O(1) per change.
 */
export function useSortableOrder(
  { port }: { port: SortableOrderPort },
  { describeError, seed, immediateFirstSave = false }: UseSortableOrderOptions = {},
): SortableOrderController {
  const [initial] = useState(() => initialOrder(seed, describeError ?? describeLoadFailure));
  const load = useLoad(port, describeError ?? describeLoadFailure, initial);
  const { reload, pending, needsReload, revision, setOrder } = load;
  const [saveError, setSaveError] = useState<string | null>(null);
  const writes = useSerialWrites();
  useEffect(() => {
    if (!initial.ready) reload();
    return port.subscribe?.(reload);
  }, [port, reload, initial.ready]);
  const onOrderChange = useCallback((next: SortableOrder, { command }: { command: SortableCommand }) => {
    setOrder(next);
    revision.current += 1;
    if (load.loadError !== null) return;
    const settle = (result: { ok: true } | { ok: false; error: unknown }) => {
      pending.current -= 1;
      setSaveError(result.ok ? null : (describeError ?? describeSaveFailure)({ error: result.error }));
      // A store can replay commands, so a later successful save need not recover an earlier move.
      if (!result.ok) needsReload.current = true;
      if (pending.current === 0 && needsReload.current) { needsReload.current = false; reload(); }
    };
    const save = () => port.save({ next, command });
    const started = immediateFirstSave && pending.current === 0 ? startSave(save) : undefined;
    if (started === null) { setSaveError(null); return; }
    pending.current += 1;
    // Join an eager async save to the same lane before any subsequent move can start.
    void writes.run({ task: async () => started ?? save() }).then(() => settle({ ok: true }), error => settle({ ok: false, error }));
  }, [port, load.loadError, describeError, immediateFirstSave, reload, pending, needsReload, revision, setOrder, writes]);
  return { order: load.order, ready: load.ready, onOrderChange, loadError: load.loadError, saveError };
}
