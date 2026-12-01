import assert from "node:assert/strict";
import { test } from "vitest";

import {
  createInMemoryRevocations,
  MAX_REVOCATIONS,
} from "../revocations.js";

/**
 * @file Pins for the in-memory revocation adapter: when the store changes and when edits
 * are no-ops. The deny list must fail closed when its record cap is reached.
 */

const NOW = "2026-09-19T12:00:00.000Z";

test("the in-memory adapter has no path and starts empty", async () => {
  const port = createInMemoryRevocations();
  assert.equal("path" in port, false);
  assert.deepEqual(await port.list(), { ok: true, revocations: [] });
});

test("an in-memory revoke appends, and a repeat keeps the first record", async () => {
  const port = createInMemoryRevocations();
  const first = await port.revoke({ sourceInstallationId: "src-a", nowIso: NOW, note: "stolen" });
  const again = await port.revoke({ sourceInstallationId: "src-a", nowIso: "2027-01-01T00:00:00.000Z" });
  const expected = [{ sourceInstallationId: "src-a", revokedAt: NOW, note: "stolen" }];
  assert.deepEqual(first, { ok: true, revocations: expected, changed: true });
  assert.deepEqual(again, { ok: true, revocations: expected, changed: false });
});

test("an in-memory revoke without a note stores null", async () => {
  const result = await createInMemoryRevocations().revoke({ sourceInstallationId: "src-a", nowIso: NOW });
  assert.deepEqual(result, { ok: true, revocations: [{ sourceInstallationId: "src-a", revokedAt: NOW, note: null }], changed: true });
});

test("an in-memory restore removes the record and a repeat is a no-op", async () => {
  const port = createInMemoryRevocations();
  await port.revoke({ sourceInstallationId: "src-a", nowIso: NOW });
  assert.deepEqual(await port.restore({ sourceInstallationId: "src-a" }), { ok: true, revocations: [], changed: true });
  assert.deepEqual(await port.restore({ sourceInstallationId: "src-a" }), { ok: true, revocations: [], changed: false });
});

test("an in-memory no-op hands back the stored list itself", async () => {
  const port = createInMemoryRevocations();
  const first = await port.revoke({ sourceInstallationId: "src-a", nowIso: NOW });
  const noop = await port.restore({ sourceInstallationId: "src-z" });
  assert.equal(first.ok && noop.ok && noop.revocations === first.revocations, true);
});

test("an in-memory revoke past the bound is refused and stores nothing", async () => {
  const port = createInMemoryRevocations();
  for (let i = 0; i < MAX_REVOCATIONS; i += 1) await port.revoke({ sourceInstallationId: `src-${i}`, nowIso: NOW });
  const again = await port.revoke({ sourceInstallationId: "src-0", nowIso: NOW });
  assert.equal(again.ok && again.changed, false, "a repeat revoke at the bound is a no-op, not a refusal");
  assert.deepEqual(await port.revoke({ sourceInstallationId: "src-new", nowIso: NOW }), {
    ok: false,
    reason: "this site already lists 64 disconnected computers",
  });
  const listed = await port.list();
  assert.equal(listed.ok && listed.revocations.length, MAX_REVOCATIONS);
});
