import { expect, test } from "vitest";
import type { VaultPutRecord } from "@jini-ai/core/contracts/vault";
import { credentialTarget, storeFixture } from "./store-fixture.js";
import { createPublishCredential, healAccountLabel } from "../store.js";

const identity = { workspaceId: "site", id: "key-1" };

test("a conditional account heal returns its committed basis and preserves the envelope and timestamps", async () => {
  const f = storeFixture([credentialTarget("host", "vendor")]);
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Selected", connection: { providerId: "host", token: "synthetic-key-a" } });
  const before = await f.site.vault.find(identity);
  if (!before) throw new Error("Fixture key is missing");
  const input = { ...identity, accountLabel: "verified-account", expectedBasis: { id: identity.id, revision: before.revision } };
  const basis = await healAccountLabel(f.deps, input);
  expect(basis).toEqual({ id: identity.id, revision: before.revision + 1 });
  const healed = await f.site.vault.find(identity);
  expect(healed).toEqual({ ...before, revision: before.revision + 1, meta: { ...before.meta, accountLabel: input.accountLabel } });
  expect(await healAccountLabel(f.deps, { ...input, expectedBasis: basis ?? input.expectedBasis })).toEqual(basis);
  expect(await f.site.vault.find(identity)).toEqual(healed);
  expect(await healAccountLabel(f.deps, { ...input, expectedBasis: { id: "another-key", revision: before.revision + 1 } })).toBeNull();
  expect(await f.site.vault.find(identity)).toEqual(healed);
});

test("the repository atomically rejects rotation between the heal's read and metadata write", async () => {
  const f = storeFixture([credentialTarget("host", "vendor")]);
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Selected", connection: { providerId: "host", token: "synthetic-key-a" } });
  const before = await f.site.vault.find(identity);
  if (!before) throw new Error("Fixture key is missing");
  const patch = f.site.vault.patchMeta.bind(f.site.vault);
  if (!before.sealed) throw new Error("Fixture key envelope is missing");
  const replacement: VaultPutRecord = { ...before, revision: before.revision + 1, sealed: { ...before.sealed, ciphertext: "replacement-envelope" } };
  f.site.vault.patchMeta = async input => {
    await f.site.vault.put({ record: replacement, expectedRevision: before.revision });
    return patch(input);
  };
  expect(await healAccountLabel(f.deps, { ...identity, accountLabel: "old-account",
    expectedBasis: { id: identity.id, revision: before.revision } })).toBeNull();
  expect(await f.site.vault.find(identity)).toEqual(replacement);
});

test("a legacy heal without a probe basis leaves the account and revision untouched", async () => {
  const f = storeFixture([credentialTarget("host", "vendor")]);
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Selected", connection: { providerId: "host", token: "synthetic-key-a" } });
  const before = await f.site.vault.find(identity);
  expect(await healAccountLabel(f.deps, { ...identity, accountLabel: "unbound-account" })).toBeNull();
  expect(await f.site.vault.find(identity)).toEqual(before);
});
