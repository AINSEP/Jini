import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createSqliteTurnPersistence } from '../../store/sqlite/index.js';
import { describe, expect, it } from 'vitest';
import { createTurnDedupe, TURN_DEDUPE_TTL_MS, TURN_IN_FLIGHT_CEILING_MS, TURN_DEDUPE_MAX_ENTRIES } from '../turn-dedupe.js';

function fixture(options: { ttlMs?: number; inFlightCeilingMs?: number; maxEntries?: number } = {}) {
  let now = 1_000;
  return { dedupe: createTurnDedupe({ clock: { nowMs: () => now } }, options), advance: (ms: number) => { now += ms; } };
}
const key = { scope: 'workspace|address', turnId: 'user-1', attemptId: 'attempt-1' };

// Ported engine cases from the CMS host's visitor-turn-dedupe.unit.test.ts. Visitor ID validation stays there.
describe('attempt-scoped turn admission', () => {
  it('refuses concurrent delivery and a lost response after provider start without spending twice', () => {
    const { dedupe } = fixture();
    let providerRuns = 0;
    const first = dedupe.admit(key);
    expect(first.admitted).toBe(true);
    if (!first.admitted) throw new Error('first admission refused');
    first.providerStarted(); providerRuns += 1;
    expect(dedupe.admit(key)).toEqual({ admitted: false, state: 'in-flight' });
    first.finish({ delivered: false });
    expect(dedupe.admit(key)).toEqual({ admitted: false, state: 'finished' });
    expect(providerRuns).toBe(1);
  });

  it('runs one more provider attempt for explicit Retry after provider error', () => {
    const { dedupe } = fixture();
    let providerRuns = 0;
    for (const attemptId of ['attempt-1', 'attempt-2']) {
      const admission = dedupe.admit({ ...key, attemptId });
      expect(admission.admitted).toBe(true);
      if (!admission.admitted) throw new Error('new attempt refused');
      admission.providerStarted(); providerRuns += 1;
      admission.finish({ delivered: false });
      expect(dedupe.admit({ ...key, attemptId })).toEqual({ admitted: false, state: 'finished' });
    }
    expect(providerRuns).toBe(2);
  });

  it('admits a new message and isolates scopes with unambiguous composite keys', () => {
    const { dedupe } = fixture();
    dedupe.admit(key);
    expect(dedupe.admit({ ...key, turnId: 'user-2' }).admitted).toBe(true);
    expect(dedupe.admit({ ...key, scope: 'another-workspace' }).admitted).toBe(true);
    expect(dedupe.admit({ scope: 'a', turnId: 'b|c', attemptId: 'd' }).admitted).toBe(true);
    expect(dedupe.admit({ scope: 'a|b', turnId: 'c', attemptId: 'd' }).admitted).toBe(true);
  });

  it('bypasses storage for missing turn or attempt identity', () => {
    const { dedupe } = fixture();
    for (const identity of [{ ...key, turnId: null }, { ...key, attemptId: null }]) {
      for (let i = 0; i < 2; i += 1) {
        const admission = dedupe.admit(identity);
        expect(admission.admitted).toBe(true);
        if (!admission.admitted) throw new Error('legacy request refused');
        admission.providerStarted(); admission.finish({ delivered: true });
      }
    }
    expect(dedupe.size()).toBe(0);
  });

  it('releases a failure before provider start, but retains delivered work without provider start', () => {
    const { dedupe } = fixture();
    const first = dedupe.admit(key);
    if (!first.admitted) throw new Error('first admission refused');
    first.finish({ delivered: false });
    const retry = dedupe.admit(key);
    expect(retry.admitted).toBe(true);
    if (!retry.admitted) throw new Error('safe retry refused');
    retry.finish({ delivered: true });
    expect(dedupe.admit(key)).toEqual({ admitted: false, state: 'finished' });
  });

  it('counts only the first finish and expires exactly at the TTL measured from finish', () => {
    const { dedupe, advance } = fixture({ ttlMs: 1_000 });
    const first = dedupe.admit(key);
    if (!first.admitted) throw new Error('first admission refused');
    advance(5_000);
    expect(dedupe.admit(key)).toEqual({ admitted: false, state: 'in-flight' });
    first.finish({ delivered: true });
    advance(999); first.finish({ delivered: false });
    expect(dedupe.admit(key)).toEqual({ admitted: false, state: 'finished' });
    advance(1);
    expect(dedupe.admit(key).admitted).toBe(true);
  });

  it('expires an abandoned in-flight entry and ignores its late finish', () => {
    const { dedupe, advance } = fixture();
    const old = dedupe.admit(key);
    if (!old.admitted) throw new Error('first admission refused');
    advance(TURN_IN_FLIGHT_CEILING_MS - 1);
    expect(dedupe.admit(key).admitted).toBe(false);
    advance(1);
    expect(dedupe.admit(key).admitted).toBe(true);
    old.providerStarted(); old.finish({ delivered: false });
    expect(dedupe.admit(key)).toEqual({ admitted: false, state: 'in-flight' });
  });

  it('bounds storage by evicting oldest entries and fences evicted handles', () => {
    const { dedupe } = fixture({ maxEntries: 2 });
    const old = dedupe.admit(key);
    if (!old.admitted) throw new Error('first admission refused');
    dedupe.admit({ ...key, attemptId: 'attempt-2' });
    dedupe.admit({ ...key, attemptId: 'attempt-3' });
    expect(dedupe.size()).toBe(2);
    expect(dedupe.admit({ ...key, attemptId: 'attempt-3' }).admitted).toBe(false);
    expect(dedupe.admit(key).admitted).toBe(true);
    old.finish({ delivered: false });
    expect(dedupe.admit(key)).toEqual({ admitted: false, state: 'in-flight' });
  });

  it('sweeps expired later entries before evicting an older live entry', () => {
    const { dedupe, advance } = fixture({ ttlMs: 5, inFlightCeilingMs: 100, maxEntries: 2 });
    dedupe.admit(key);
    const later = dedupe.admit({ ...key, attemptId: 'later' });
    if (!later.admitted) throw new Error('later admission refused');
    later.finish({ delivered: true }); advance(5);
    expect(dedupe.admit({ ...key, attemptId: 'new' }).admitted).toBe(true);
    expect(dedupe.size()).toBe(2);
    expect(dedupe.admit(key)).toEqual({ admitted: false, state: 'in-flight' });
  });

  it('documents the transient default bounds and rejects an invalid capacity', () => {
    expect([TURN_DEDUPE_TTL_MS, TURN_IN_FLIGHT_CEILING_MS, TURN_DEDUPE_MAX_ENTRIES]).toEqual([600_000, 1_800_000, 10_000]);
    for (const maxEntries of [0, -1, 1.5, NaN, Infinity]) {
      expect(() => fixture({ maxEntries })).toThrow(RangeError);
    }
  });
});

it('remembers active and finished attempts across restarts until their deadlines', () => {
  const saved = new Map<string, string>();
  const persistence = {
    load: () => [...saved],
    put: (key: string, value: string) => saved.set(key, value),
    remove: (key: string) => saved.delete(key),
  };
  let now = 0;
  const restart = () => createTurnDedupe({ clock: { nowMs: () => now } }, { persistence });
  const first = restart().admit(key);
  expect(restart().admit(key)).toEqual({ admitted: false, state: 'in-flight' });
  if (!first.admitted) throw new Error('expected admission');
  first.providerStarted();
  first.finish({ delivered: false });
  expect(restart().admit(key)).toEqual({ admitted: false, state: 'finished' });
  now += TURN_DEDUPE_TTL_MS;
  expect(restart().admit(key).admitted).toBe(true);
});

it('restores admission order and releases unspent attempts after reopening SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'saved-turns-'));
  const reopen = (work: (port: ReturnType<typeof createTurnDedupe>) => void) => {
    const db = new Database(join(dir, 'turns.sqlite'));
    try {
      const persistence = createSqliteTurnPersistence({ db, namespace: 'chat' });
      work(createTurnDedupe({ clock: { nowMs: () => 1 } }, { persistence, maxEntries: 2 }));
    } finally { db.close(); }
  };
  const retry = { ...key, attemptId: 'retry' };
  try {
    reopen(port => {
      const first = port.admit(key);
      const second = port.admit(retry);
      if (!first.admitted || !second.admitted) throw new Error('expected new attempts');
      second.finish({ delivered: false });
      first.finish({ delivered: true });
    });
    reopen(port => {
      expect(port.admit(key)).toEqual({ admitted: false, state: 'finished' });
      expect(port.admit(retry).admitted).toBe(true);
    });
    reopen(port => {
      expect(port.admit({ ...key, attemptId: 'fresh' }).admitted).toBe(true);
      expect(port.admit(retry)).toEqual({ admitted: false, state: 'in-flight' });
      expect(port.admit(key).admitted).toBe(true);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
