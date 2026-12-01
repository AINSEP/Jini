import assert from "node:assert/strict";
import { test } from "vitest";

import { isKnownPermission, listPermissions, registerPermission } from "../permissions.js";

/**
 * @file The registered permission catalog.
 * See docs/decisions/DR-001-identity-and-session-boundary.md.
 */

test("REQ-03: the base catalog includes the seed-time vocabulary (content/media/theme/plugin/changeset/member/user/role/settings/apikey)", () => {
  const ids = listPermissions({}).map((p) => p.id);
  for (const expected of [
    "content.read",
    "content.write",
    "content.publish",
    "content.delete",
    "media.write",
    "theme.set",
    "plugin.read",
    "plugin.enable",
    "plugin.disable",
    "changeset.read",
    "changeset.revert",
    "member.manage",
    "user.manage",
    "role.manage",
    "settings.write",
    "apikey.manage",
  ]) {
    assert.ok(ids.includes(expected), `catalog is missing '${expected}'`);
  }
});

test("REQ-03: isKnownPermission is true for a catalog entry and false for an unregistered string", () => {
  assert.equal(isKnownPermission({ id: "content.write" }), true);
  assert.equal(isKnownPermission({ id: "not-a-real-permission" }), false);
});

test("the owner wildcard '*' is deliberately excluded from the registrable catalog", () => {
  assert.equal(isKnownPermission({ id: "*" }), false);
});

test("analytics.read is registered (analytics recent-hits authz gate)", () => {
  assert.equal(isKnownPermission({ id: "analytics.read" }), true);
});

test("REQ-03: a feature can register an additional permission at startup, idempotently", () => {
  registerPermission({ id: "billing.write", owner: "billing-plugin", description: "Manage billing." });
  assert.equal(isKnownPermission({ id: "billing.write" }), true);

  // Re-registering the same id is an idempotent overwrite, not a duplicate entry.
  registerPermission({ id: "billing.write", owner: "billing-plugin", description: "Manage billing (updated)." });
  const matches = listPermissions({}).filter((p) => p.id === "billing.write");
  assert.equal(matches.length, 1);
  assert.equal(matches[0]!.description, "Manage billing (updated).");
});

// F1 fix wave (Stryker L1 §4: permissions.ts:38-39 guard + thrown error survived).
test("F1: registering the owner wildcard `*` is refused with IdentityValidationError, and the catalog is unchanged", async () => {
  const { IdentityValidationError } = await import("../errors.js");
  const before = listPermissions({}).map((p) => p.id);
  assert.throws(
    () => registerPermission({ id: "*", owner: "evil-plugin", description: "everything" }),
    (error: unknown) => error instanceof IdentityValidationError && error.message === "the owner wildcard cannot be registered as a permission",
  );
  assert.deepEqual(listPermissions({}).map((p) => p.id), before);
  assert.equal(isKnownPermission({ id: "*" }), false);
  // Near-misses are ordinary ids, not the wildcard.
  registerPermission({ id: "*.read", owner: "p", description: "d" });
  assert.equal(isKnownPermission({ id: "*.read" }), true);
});
