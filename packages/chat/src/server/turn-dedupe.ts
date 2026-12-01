/**
 * Bounded, process-local admission for repeated delivery of the SAME attempt.
 * Extracted from Tovu's visitor-turn-dedupe.ts; validation and scope policy belong to hosts.
 * Explicit Retry supplies a fresh attemptId even when turnId (the user message) is unchanged.
 * Entries expire, can be evicted at capacity, and do not survive restart or span processes.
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
interface Store { entries: Map<string, Entry>; clock: { nowMs(): number }; ttlMs: number; inFlightCeilingMs: number; maxEntries: number }

function makeRoom({ entries, nowMs, maxEntries }: {
  entries: Map<string, Entry>; nowMs: number; maxEntries: number;
}, _options = {}): void {
  if (entries.size < maxEntries) return;
  for (const [key, entry] of entries) if (entry.expiresAtMs <= nowMs) entries.delete(key);
  while (entries.size >= maxEntries) entries.delete(entries.keys().next().value!);
}

function admissionHandle({ store, key, entry }: { store: Store; key: string; entry: Entry }, _options = {}): TurnAdmission {
  return {
    admitted: true,
    providerStarted() { entry.providerStarted = true; },
    finish({ delivered }) {
      // A stale handle cannot finish or release a replacement after expiry/eviction.
      if (entry.state !== 'in-flight' || store.entries.get(key) !== entry) return;
      if (!delivered && !entry.providerStarted) { store.entries.delete(key); return; }
      entry.state = 'finished';
      entry.expiresAtMs = store.clock.nowMs() + store.ttlMs;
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
  store.entries.delete(key);
  makeRoom({ entries: store.entries, nowMs, maxEntries: store.maxEntries });
  const entry: Entry = { state: 'in-flight', expiresAtMs: nowMs + store.inFlightCeilingMs, providerStarted: false };
  store.entries.set(key, entry);
  return admissionHandle({ store, key, entry });
}

/** Admission is O(1) amortised; the sweep at capacity is O(maxEntries). */
export function createTurnDedupe(
  { clock }: { clock: { nowMs(): number } },
  { ttlMs = TURN_DEDUPE_TTL_MS, inFlightCeilingMs = TURN_IN_FLIGHT_CEILING_MS, maxEntries = TURN_DEDUPE_MAX_ENTRIES }:
    { ttlMs?: number; inFlightCeilingMs?: number; maxEntries?: number } = {},
): TurnDedupePort {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new RangeError('maxEntries must be a positive safe integer');
  const store: Store = { entries: new Map(), clock, ttlMs, inFlightCeilingMs, maxEntries };
  return { admit: identity => admitAttempt({ store, ...identity }), size: () => store.entries.size };
}
