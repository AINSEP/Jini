import { AsyncLocalStorage } from "node:async_hooks";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { expect, test } from "vitest";
import Database from "better-sqlite3";
import { sql } from "kysely";
import { sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { MAX_REVOCATIONS } from "../revocations.js";
import { SqlPublishTrustRevocationStore, publishTrustRevocationStoreFor, type PublishTrustRevocationDatabase } from "../revocations.sql.js";

test("two different revokes at the cap cannot both land", async () => {
  const database = new Database(":memory:");
  const base = sqliteKernel<PublishTrustRevocationDatabase>({ source: database });
  await base.execute(sql`CREATE TABLE publish_trust_revocations (source_installation_id TEXT PRIMARY KEY, revoked_at TEXT NOT NULL, note TEXT)`);
  const rows = Array.from({ length: MAX_REVOCATIONS - 1 }, (_, i) => ({ source_installation_id: `source-${i}`, revoked_at: "2026-11-25T00:00:00Z", note: null }));
  await base.run(db => db.insertInto("publish_trust_revocations").values(rows).execute());
  const context = new AsyncLocalStorage<{ release?: () => void; locked?: boolean }>();
  let tail = Promise.resolve();
  const store = new SqlPublishTrustRevocationStore({ kernel: {
    ...base,
    run: fn => {
      const state = context.getStore();
      if (state && !state.locked) throw new Error("read before lock");
      return base.run(fn);
    },
    transaction: run => context.run({}, async () => {
      try { return await run(); }
      finally { context.getStore()?.release?.(); }
    }),
    lockKey: async key => {
      expect(key).toBe("publish_trust_revocations");
      const previous = tail;
      const state = context.getStore();
      if (!state) throw new Error("lock outside transaction");
      tail = new Promise<void>(resolve => { state.release = resolve; });
      await previous;
      state.locked = true;
    },
  } });
  try {
    const results = await Promise.all([
      store.revoke({ sourceInstallationId: "one", nowIso: "2026-11-25T00:00:00Z" }),
      store.revoke({ sourceInstallationId: "two", nowIso: "2026-11-25T00:00:00Z" }),
    ]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    const result = await store.list();
    expect(result.ok && result.revocations.length).toBe(MAX_REVOCATIONS);
    const winner = results.find(result => result.ok);
    if (!winner?.ok) throw new Error("no revoke landed");
    const sourceInstallationId = winner.revocations.find(row => row.sourceInstallationId === "one" || row.sourceInstallationId === "two")?.sourceInstallationId;
    if (!sourceInstallationId) throw new Error("winner missing");
    expect(await store.restore({ sourceInstallationId })).toMatchObject({ ok: true, changed: true });
  } finally { await base.close(); }
});

test("failed health read does not open an empty deny list", async () => {
  const base = sqliteKernel<PublishTrustRevocationDatabase>({ source: new Database(":memory:") });
  try {
    await expect(publishTrustRevocationStoreFor({ kernel: base })).rejects.toThrow("Publish trust revocations could not be read during startup.");
  } finally { await base.close(); }
});

test("an unreadable store makes list return ok:false, never an empty ok:true", async () => {
  const base = sqliteKernel<PublishTrustRevocationDatabase>({ source: new Database(":memory:") });
  try {
    const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
    expect(await new SqlPublishTrustRevocationStore({ kernel: base }, { reporter }).list()).toMatchObject({ ok: false, reason: "The list of disconnected computers could not be read. (error ERR-1111-1111-1111-0001)" });
    expect(reports).toHaveLength(1);
  } finally { await base.close(); }
});

test("revoke is idempotent without replacing the original reason, and restoring an absent computer changes nothing", async () => {
  const kernel = sqliteKernel<PublishTrustRevocationDatabase>({ source: new Database(":memory:") });
  try {
    await kernel.execute(sql`CREATE TABLE publish_trust_revocations (source_installation_id TEXT PRIMARY KEY, revoked_at TEXT NOT NULL, note TEXT)`);
    const store = await publishTrustRevocationStoreFor({ kernel });
    const first = { sourceInstallationId: "retired-source", revokedAt: "2026-11-25T00:00:00Z", note: "Computer replaced" };
    expect(await store.revoke({ sourceInstallationId: first.sourceInstallationId, nowIso: first.revokedAt, note: first.note })).toEqual({
      ok: true, changed: true, revocations: [first],
    });
    expect(await store.revoke({ sourceInstallationId: first.sourceInstallationId, nowIso: "2026-11-26T00:00:00Z", note: "Other reason" })).toEqual({
      ok: true, changed: false, revocations: [first],
    });
    expect(await store.restore({ sourceInstallationId: "different-source" })).toEqual({ ok: true, changed: false, revocations: [first] });
    expect(await store.list()).toEqual({ ok: true, revocations: [first] });
  } finally {
    await kernel.close();
  }
});

test("rejects reads and both mutations when an old database already holds too many records", async () => {
  const kernel = sqliteKernel<PublishTrustRevocationDatabase>({ source: new Database(":memory:") });
  try {
    await kernel.execute(sql`CREATE TABLE publish_trust_revocations (source_installation_id TEXT PRIMARY KEY, revoked_at TEXT NOT NULL, note TEXT)`);
    const rows = Array.from({ length: MAX_REVOCATIONS + 1 }, (_, i) => ({
      source_installation_id: `source-${i}`, revoked_at: "2026-11-25T00:00:00Z", note: null,
    }));
    await kernel.run(db => db.insertInto("publish_trust_revocations").values(rows).execute());
    const store = new SqlPublishTrustRevocationStore({ kernel });
    const refusal = { ok: false, reason: `revocation list holds more than ${MAX_REVOCATIONS} records` };
    expect(await store.list()).toEqual(refusal);
    expect(await store.revoke({ sourceInstallationId: "extra", nowIso: "2026-11-26T00:00:00Z" })).toEqual(refusal);
    expect(await store.restore({ sourceInstallationId: "source-0" })).toEqual(refusal);
    expect(await kernel.run(db => db.selectFrom("publish_trust_revocations").selectAll().orderBy("source_installation_id").execute()))
      .toEqual([...rows].sort((a, b) => a.source_installation_id < b.source_installation_id ? -1 : 1));
  } finally {
    await kernel.close();
  }
});

test("returns a write refusal when the database rejects insert or delete without changing admission records", async () => {
  const kernel = sqliteKernel<PublishTrustRevocationDatabase>({ source: new Database(":memory:") });
  try {
    await kernel.execute(sql`CREATE TABLE publish_trust_revocations (source_installation_id TEXT PRIMARY KEY, revoked_at TEXT NOT NULL, note TEXT)`);
    const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001", "ERR-1111-1111-1111-0002"], iso: "2026-01-01T00:00:00.000Z" });
    const store = new SqlPublishTrustRevocationStore({ kernel }, { reporter });
    const nowIso = "2026-11-25T00:00:00Z";
    expect(await store.revoke({ sourceInstallationId: "kept", nowIso })).toEqual({
      ok: true, changed: true, revocations: [{ sourceInstallationId: "kept", revokedAt: nowIso, note: null }],
    });
    await kernel.execute(sql`CREATE TRIGGER deny_insert BEFORE INSERT ON publish_trust_revocations BEGIN SELECT RAISE(ABORT, 'insert refused'); END`);
    await kernel.execute(sql`CREATE TRIGGER deny_delete BEFORE DELETE ON publish_trust_revocations BEGIN SELECT RAISE(ABORT, 'delete refused'); END`);
    expect(await store.revoke({ sourceInstallationId: "missing", nowIso })).toEqual({
      ok: false, reason: "The disconnected-computer list could not be updated. Refresh it before trying again. (error ERR-1111-1111-1111-0001)",
    });
    expect(await store.restore({ sourceInstallationId: "kept" })).toEqual({
      ok: false, reason: "The disconnected-computer list could not be updated. Refresh it before trying again. (error ERR-1111-1111-1111-0002)",
    });
    expect(reports).toHaveLength(2);
    expect(await store.list()).toEqual({ ok: true, revocations: [{ sourceInstallationId: "kept", revokedAt: nowIso, note: null }] });
  } finally {
    await kernel.close();
  }
});
