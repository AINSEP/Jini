import { addressInUse, ascendingPorts, tryPorts } from './port-attempts.js';

export interface PreviewPortLease<T> {
  readonly port: number;
  readonly value: T;
  stop(): Promise<void>;
}

interface PreviewStarter<T> {
  start: (port: number) => T | Promise<T>;
  stop: (value: T) => void | Promise<void>;
}

interface PreviewBindOptions {
  /** Ordered candidates for this service. Omit for ascending order. */
  ports?: readonly number[];
  /** One real bind, bypassing local claims/reservations for deliberately distinct addresses. */
  exactPort?: number;
}

export interface PreviewPortPicker {
  bind<T>(required: PreviewStarter<T>, optional?: PreviewBindOptions): Promise<PreviewPortLease<T>>;
}

export class PreviewPortExhaustedError extends Error {
  constructor() {
    super('No free preview port in the configured candidates. Free a port or widen the range.');
    this.name = 'PreviewPortExhaustedError';
  }
}

function inRange(port: number, { firstPort, lastPort }: { firstPort: number; lastPort: number }): boolean {
  return Number.isInteger(port) && port >= firstPort && port <= lastPort;
}

function* unclaimedPorts(ports: Iterable<number>, isClaimed: (port: number) => boolean): Generator<number> {
  // Check claims on each iteration, since other starts may run while an adapter awaits its bind.
  for (const port of ports) if (!isClaimed(port)) yield port;
}

function stopThenRelease({ stop, release }: { stop: () => void | Promise<void>; release: () => void }): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => {
    // Share an in-flight stop and keep the claim when the adapter cannot confirm shutdown.
    pending ??= Promise.resolve().then(stop).then(release, (error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

/** Coordinate real preview binds over a bounded range. The host owns address selection and teardown. */
export function createPreviewPortPicker(
  range: { firstPort: number; lastPort: number },
  { reservedPorts = [], isPortInUse = addressInUse }: {
    reservedPorts?: readonly number[];
    isPortInUse?: (error: unknown) => boolean;
  } = {},
): PreviewPortPicker {
  const { firstPort, lastPort } = range;
  if (!inRange(firstPort, { firstPort: 1, lastPort })) throw new RangeError('Invalid preview port range');
  if (!inRange(lastPort, { firstPort, lastPort: 65535 })) throw new RangeError('Invalid preview port range');
  const bounded = (port: number): boolean => inRange(port, { firstPort, lastPort });
  if (!reservedPorts.every(bounded)) throw new RangeError('Reserved preview ports must be in the configured range');

  const reserved = new Set(reservedPorts);
  const claims = new Map<number, number>();
  function claim(port: number): () => void {
    claims.set(port, (claims.get(port) ?? 0) + 1);
    return () => {
      // Exact binds can deliberately share a port, so releasing one must not remove another's claim.
      const count = claims.get(port) ?? 0;
      if (count > 1) claims.set(port, count - 1);
      else claims.delete(port);
    };
  }

  function candidates({ ports, exactPort }: PreviewBindOptions): Iterable<number> {
    if (exactPort !== undefined) {
      if (!bounded(exactPort)) throw new RangeError('Exact preview port must be in the configured range');
      return [exactPort];
    }
    // Array iteration fills holes with undefined, which every() would skip on the original array.
    const explicit = ports ? Array.from(ports) : undefined;
    if (explicit && !explicit.every(bounded)) throw new RangeError('Preview candidates must be in the configured range');
    const ordered = explicit ? new Set(explicit) : ascendingPorts(firstPort, lastPort);
    return unclaimedPorts(ordered, (port) => reserved.has(port) || claims.has(port));
  }

  async function bind<T>({ start, stop }: PreviewStarter<T>, optional: PreviewBindOptions = {}): Promise<PreviewPortLease<T>> {
    const started = await tryPorts({ ports: candidates(optional), isPortInUse, async start(port) {
      const release = claim(port);
      try { return { value: await start(port), release }; }
      catch (error) { release(); throw error; }
    } });
    if (!started.ok) throw new PreviewPortExhaustedError();
    const { port, value: { value, release } } = started;
    return { port, value, stop: stopThenRelease({ stop: () => stop(value), release }) };
  }

  return { bind };
}
