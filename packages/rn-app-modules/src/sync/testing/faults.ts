/**
 * @file A deterministic failure injector for the fixture hosts.
 *
 * A point is a named step inside a simulated transaction. A configured point throws exactly once
 * (or every time), which lets a test fail *mid-commit* and then prove that nothing from that
 * commit is visible: the host only swaps its working copy in after the last point.
 */

/** One named failure point. */
export type FaultPoint =
  | 'local.commitWrite.record'
  | 'local.commitWrite.queue'
  | 'local.applyPush.beforeCursor'
  | 'local.applyChanges.beforeCursor'
  | 'local.saveSnapshot.beforeCursor'
  | 'server.push.mutation'
  | 'server.push.receipt'
  | 'server.push.change';

/** The failure injector a test configures before driving the client. */
export interface FaultInjector {
  /** Throws at `point` if it is armed. */
  checkpoint(point: FaultPoint): void;
  /** Arms a point to throw once. */
  failOnce(point: FaultPoint): void;
  /** Arms a point to throw on every hit. */
  failAlways(point: FaultPoint): void;
  /** Disarms every point. */
  clear(): void;
}

/** The error a checkpoint throws. Distinct so a test can assert rollback, not a logic bug. */
export class InjectedFault extends Error {
  readonly point: FaultPoint;

  constructor({ point }: { point: FaultPoint }) {
    super(`injected fault at ${point}`);
    this.name = 'InjectedFault';
    this.point = point;
  }
}

/**
 * Creates an injector with no armed points.
 *
 * @complexity O(1) per checkpoint.
 */
export function createFaultInjector(): FaultInjector {
  const once = new Set<FaultPoint>();
  const always = new Set<FaultPoint>();
  return {
    checkpoint(point): void {
      if (always.has(point)) throw new InjectedFault({ point });
      if (once.delete(point)) throw new InjectedFault({ point });
    },
    failOnce(point): void { once.add(point); },
    failAlways(point): void { always.add(point); },
    clear(): void { once.clear(); always.clear(); },
  };
}
