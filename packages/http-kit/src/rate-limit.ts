/** Fixed-window counting over a host-owned clock and counter store. */

import type { Clock } from '@jini-ai/core/primitives';
import type { RateLimiter, RateLimitResult } from '@jini-ai/core/contracts/server';
import type { ClientIpSource, RateLimitProfile } from '@jini-ai/core/contracts/site/http-kit-rate-limit';
export type { Clock } from '@jini-ai/core/primitives';
export type { ClientIpSource, RateLimitProfile } from '@jini-ai/core/contracts/site/http-kit-rate-limit';

export interface CounterWindow {
  readonly windowStartMs: number;
  readonly count: number;
}

/**
 * Async storage port. Dedicate one store to one limiter; checks are serialized
 * within that limiter. Sharing a store across processes requires a different,
 * atomic distributed algorithm. Stored values are replaced, never mutated.
 */
export interface CounterStore {
  get(required: { key: string }): Promise<CounterWindow | undefined>;
  set(required: { key: string; state: CounterWindow }, optional?: CounterExpiry): Promise<void>;
  delete(required: { key: string }): Promise<void>;
  entries(required: Record<string, never>): Promise<Iterable<readonly [string, CounterWindow]>>;
  size(required: Record<string, never>): Promise<number>;
}

/** The limiter supplies its clock and window end so expiry uses the same time base as counting. */
export interface CounterExpiry {
  readonly nowMs: number;
  readonly expiresAtMs: number;
}

export class CounterStoreCapacityError extends Error {
  constructor() {
    super('The rate-limit counter store is at capacity.');
    this.name = 'CounterStoreCapacityError';
  }
}

interface MemoryCounter { readonly state: CounterWindow; readonly expiresAtMs: number }

function sweepMemoryCounters({ windows, nowMs }: { windows: Map<string, MemoryCounter>; nowMs: number }): number {
  let earliest = Infinity;
  for (const [key, counter] of windows) {
    if (counter.expiresAtMs <= nowMs) windows.delete(key);
    else earliest = Math.min(earliest, counter.expiresAtMs);
  }
  return earliest;
}

/**
 * Creates an isolated in-memory CounterStore adapter.
 * @param _required - No required configuration for this adapter.
 * @param optional.maxKeys - Refuse new keys at capacity if no expired window can be reclaimed.
 * @returns A new store; construct one for each limiter.
 */
export function createMemoryCounterStore(
  _required: Record<string, never>,
  { maxKeys }: { maxKeys?: number } = {},
): CounterStore {
  if (maxKeys !== undefined && (!Number.isSafeInteger(maxKeys) || maxKeys <= 0)) {
    throw new RangeError('The maximum number of counter keys must be a positive safe integer.');
  }
  const windows = new Map<string, MemoryCounter>();
  const capacity = maxKeys ?? Infinity;
  let earliest = Infinity;
  return {
    get: async ({ key }) => windows.get(key)?.state,
    set: async ({ key, state }, expiry) => {
      if (!windows.has(key) && windows.size >= capacity) {
        // A flood of new keys while full must not trigger repeated linear scans.
        if (expiry && expiry.nowMs >= earliest) earliest = sweepMemoryCounters({ windows, nowMs: expiry.nowMs });
        if (windows.size >= capacity) throw new CounterStoreCapacityError();
      }
      const expiresAtMs = expiry?.expiresAtMs ?? Infinity;
      earliest = Math.min(earliest, expiresAtMs);
      windows.set(key, { state: { ...state }, expiresAtMs });
    },
    delete: async ({ key }) => { windows.delete(key); },
    entries: async () => entries(windows),
    size: async () => windows.size,
  };
}

function* entries(windows: Map<string, MemoryCounter>): Iterable<readonly [string, CounterWindow]> {
  for (const [key, { state }] of windows) yield [key, state];
}

/** Whole seconds a rejected caller must wait for its window to end; never less than one. */
function secondsUntilWindowEnds({ windowStartMs, windowMs, nowMs }: { windowStartMs: number; windowMs: number; nowMs: number }): number {
  return Math.max(1, Math.ceil((windowStartMs + windowMs - nowMs) / 1000));
}

// An injected clock makes window boundaries deterministic without real-time sleeps; a fresh
// dedicated store keeps limiter instances isolated instead of sharing module-global counters.
/**
 * Builds a fixed-window limiter, preserving max+burst and ceil-to-second retry
 * delays. Counter updates and periodic eviction run in arrival order across
 * storage awaits. Rejected checks do not consume more of the budget.
 * @param required - Host profile, clock and dedicated counter store.
 * @param options - Optional live max resolver, awaited within the check queue. Window duration
 * and burst stay fixed; changing the max never resets counts. Resolver failures reject checks.
 * @returns An async limiter. Storage failures reject the caller's check.
 * Invalid keys reject with TypeError before storage or queue state is touched.
 * @example const result = await limiter.check({ key: clientIp });
 */
export function createRateLimiter(
  { profile, clock, store }: { profile: RateLimitProfile; clock: Clock; store: CounterStore },
  { getMax }: { getMax?: (required: { key: string }, optional: Record<string, never>) => number | Promise<number> } = {},
): RateLimiter {
  const windowMs = profile.windowSeconds * 1000;
  let lastSweepMs: number | null = null;
  let pending: Promise<void> = Promise.resolve();

  /** Read the current budget without changing the active window; invalid policy fails closed. */
  async function budgetFor(key: string): Promise<number> {
    const max = getMax ? await getMax({ key }, {}) : profile.max;
    if (!Number.isInteger(max) || max < 0) throw new RangeError('rate limit max must be a non-negative integer');
    return max + profile.burst;
  }

  // Expiry sweeps prevent attacker-controlled keys (for example rotating anonymous source IPs)
  // from accumulating forever. Work is O(tracked keys) only once per window; per-request full
  // scans would replace a memory-exhaustion risk with linear request latency. Active key volume
  // still determines memory use, and separate in-memory processes each retain their own budget.
  async function sweepExpired(nowMs: number): Promise<void> {
    if (lastSweepMs === null) {
      lastSweepMs = nowMs;
    } else if (nowMs - lastSweepMs >= windowMs) {
      // One scan per window, rather than one per request. Sweep cost is linear
      // in tracked keys; expired entries behave exactly like missing entries.
      for (const [expiredKey, state] of await store.entries({})) {
        if (nowMs - state.windowStartMs >= windowMs) await store.delete({ key: expiredKey });
      }
      lastSweepMs = nowMs;
    }
  }

  async function consume(key: string): Promise<RateLimitResult> {
    // Resolve inside the serialized check: a settings change must not reset consumed counters
    // or create independent queues over the same store. Resolver failures fail closed.
    const effectiveMax = await budgetFor(key);
    const nowMs = clock.nowMs();
    await sweepExpired(nowMs);

    const existing = await store.get({ key });
    if (!existing || nowMs - existing.windowStartMs >= windowMs) {
      if (effectiveMax === 0) return { allowed: false, retryAfterSeconds: Math.ceil(windowMs / 1000) };
      await store.set({ key, state: { windowStartMs: nowMs, count: 1 } }, { nowMs, expiresAtMs: nowMs + windowMs });
      return { allowed: true };
    }
    if (existing.count < effectiveMax) {
      await store.set({ key, state: { ...existing, count: existing.count + 1 } }, { nowMs, expiresAtMs: existing.windowStartMs + windowMs });
      return { allowed: true };
    }
    return { allowed: false, retryAfterSeconds: secondsUntilWindowEnds({ windowStartMs: existing.windowStartMs, windowMs, nowMs }) };
  }

  return {
    check: async (required) => {
      const key = required?.key;
      // Positional or missing keys must never merge unrelated clients into an undefined bucket.
      if (typeof key !== "string" || key === "") throw new TypeError("rate limit key must be a non-empty string");
      const result = pending.then(() => consume(key));
      // Only the queue's tail contains the failure. The caller still receives
      // the rejection, and later checks can try the adapter again.
      pending = result.then(() => undefined, () => undefined);
      return result;
    },
    size: () => pending.then(() => store.size({})),
  };
}

/**
 * Host trust policy. A fallback may use framework-resolved `source.ip` only
 * when the host has configured that framework's proxy trust appropriately.
 */
export interface ClientIpPolicy {
  readonly unknownAddress: string;
  isTrustedProxy(required: { address: string }): boolean;
  fallbackAddress(required: { source: ClientIpSource; socketPeer: string }): string;
}

/**
 * Reads the first forwarded hop only when the immediate peer is trusted.
 * @param required - Request source and explicit host trust/fallback policy.
 * @returns The forwarded IP for a trusted peer, or the policy's fallback.
 */
export function resolveClientIp(
  { source, policy }: { source: ClientIpSource; policy: ClientIpPolicy },
  _optional: Record<string, never> = {},
): string {
  const socketPeer = source.socket?.remoteAddress ?? policy.unknownAddress;
  if (policy.isTrustedProxy({ address: socketPeer })) {
    const header = source.headers['x-forwarded-for'];
    const value = Array.isArray(header) ? header[0] : header;
    const firstHop = value?.split(',')[0]?.trim();
    if (firstHop) return firstHop;
  }
  return policy.fallbackAddress({ source, socketPeer });
}
