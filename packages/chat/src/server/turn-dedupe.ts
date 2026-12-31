/**
 * Bounded, single-writer admission for repeated delivery of the SAME attempt.
 * Validation and scope policy belong to hosts.
 * Explicit Retry supplies a fresh attemptId even when turnId (the user message) is unchanged.
 * Entries expire, can be evicted at capacity, and survive restart with host persistence.
 * This guard neither provides permanent exactly-once execution nor stores/replays lost replies.
 */
export const TURN_DEDUPE_TTL_MS = 10 * 60_000;
export const TURN_IN_FLIGHT_CEILING_MS = 30 * 60_000;
export const TURN_DEDUPE_MAX_ENTRIES = 10_000;

export type TurnAdmission =
  | { readonly admitted: true; providerStarted(): void;
      finish(required: { delivered: boolean }, optional?: Record<string, never>): void }
  | { readonly admitted: false; readonly state: 'in-flight' | 'finished' };

export interface TurnDedupePort {
  /** Hosts validate identities and derive scope before admission; missing identity bypasses storage. */
  admit(required: { scope: string; turnId: string | null; attemptId: string | null }, optional?: Record<string, never>): TurnAdmission;
  size(): number;
}
interface Entry { state: 'in-flight' | 'finished'; expiresAtMs: number; providerStarted: boolean }
/** One writer per namespace. Writes commit synchronously before admission returns.
 * Load in insertion order so the same oldest entry is evicted after restart. */
export interface TurnPersistence {
  load(): Iterable<readonly [string, string]>;
  put(key: string, value: string): void;
  remove(key: string): void;
}

function restore(persistence: TurnPersistence | undefined, now: number, maxEntries: number) {
  const entries = new Map<string, Entry>();
  if (!persistence) return entries;
  for (const [key, value] of persistence.load()) {
    const entry = JSON.parse(value) as Entry;
    if (!Number.isFinite(entry.expiresAtMs) || !['finished', 'in-flight'].includes(entry.state)) {
      throw new Error('Invalid saved turn');
    }
    if (entry.expiresAtMs <= now) persistence.remove(key);
    else entries.set(key, entry);
  }
  while (entries.size > maxEntries) forget(entries, persistence, entries.keys().next().value!);
  return entries;
}

function forget(entries: Map<string, Entry>, persistence: TurnPersistence | undefined, key: string) {
  persistence?.remove(key);
  entries.delete(key);
}

interface Store { persistence: TurnPersistence | undefined; entries: Map<string, Entry>; clock: { nowMs(): number }; ttlMs: number; inFlightCeilingMs: number; maxEntries: number }

function makeRoom({ entries, nowMs, maxEntries, persistence }: {
  persistence: TurnPersistence | undefined;
  entries: Map<string, Entry>; nowMs: number; maxEntries: number;
}, _options = {}): void {
  if (entries.size < maxEntries) return;
  for (const [key, entry] of entries) if (entry.expiresAtMs <= nowMs) forget(entries, persistence, key);
  while (entries.size >= maxEntries) forget(entries, persistence, entries.keys().next().value!);
}

function admissionHandle({ store, key, entry }: { store: Store; key: string; entry: Entry }, _options = {}): TurnAdmission {
  return {
    admitted: true,
    providerStarted() { entry.providerStarted = true; },
    finish({ delivered }) {
      // A stale handle cannot finish or release a replacement after expiry/eviction.
      if (entry.state !== 'in-flight' || store.entries.get(key) !== entry) return;
      if (!delivered && !entry.providerStarted) { forget(store.entries, store.persistence, key); return; }
      const finished = { ...entry, state: 'finished' as const, expiresAtMs: store.clock.nowMs() + store.ttlMs };
      store.persistence?.put(key, JSON.stringify(finished));
      store.entries.set(key, finished);
    },
  };
}

function admitAttempt({ store, scope, turnId, attemptId }: {
  store: Store; scope: string; turnId: string | null; attemptId: string | null;
}, _options = {}): TurnAdmission {
  if (turnId === null || attemptId === null) return { admitted: true, providerStarted() {}, finish() {} };
  // JSON tuple encoding prevents delimiter collisions in host-derived scopes and opaque IDs.
  const key = JSON.stringify([scope, turnId, attemptId]);
  const nowMs = store.clock.nowMs();
  const existing = store.entries.get(key);
  if (existing && existing.expiresAtMs > nowMs) return { admitted: false, state: existing.state };
  if (existing) forget(store.entries, store.persistence, key);
  makeRoom({ persistence: store.persistence, entries: store.entries, nowMs, maxEntries: store.maxEntries });
  const entry: Entry = { state: 'in-flight', expiresAtMs: nowMs + store.inFlightCeilingMs, providerStarted: false };
  store.persistence?.put(key, JSON.stringify(entry));
  store.entries.set(key, entry);
  return admissionHandle({ store, key, entry });
}

/** Admission is O(1) amortised; the sweep at capacity is O(maxEntries). */
export function createTurnDedupe(
  { clock }: { clock: { nowMs(): number } },
  { persistence, ttlMs = TURN_DEDUPE_TTL_MS, inFlightCeilingMs = TURN_IN_FLIGHT_CEILING_MS, maxEntries = TURN_DEDUPE_MAX_ENTRIES }:
    { persistence?: TurnPersistence; ttlMs?: number; inFlightCeilingMs?: number; maxEntries?: number } = {},
): TurnDedupePort {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new RangeError('maxEntries must be a positive safe integer');
  const store: Store = { entries: restore(persistence, clock.nowMs(), maxEntries), persistence, clock, ttlMs, inFlightCeilingMs, maxEntries };
  return { admit: identity => admitAttempt({ store, ...identity }), size: () => store.entries.size };
}
