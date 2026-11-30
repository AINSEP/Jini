import { expect, test } from "vitest";
import { webcrypto } from "node:crypto";
import type { DeployCredentialCheck, LoadedDeployTarget } from "../../deploy-targets/types.js";
import { createDeployHostKit } from "../../deploy-targets/host-kit.js";
import { credentialTarget, storeFixture } from "../../publish-credentials/__tests__/store-fixture.js";
import { createPublishCredential, describeCredential, healAccountLabel, updatePublishCredential } from "../../publish-credentials/store.js";
import { resolveForPublish, hasDefaultForPublish } from "../../publish-credentials/store-resolution.js";
import { createEnvPublishCredentialSource } from "../credentials.js";
import { InMemoryPublishCredentialVerificationCache, verifyPublishCredential, verifyPublishCredentialById,
  type VerifyPublishCredentialDeps } from "../verify.js";

const slot = { workspaceId: "site", target: "host" };
const selected = { workspaceId: slot.workspaceId, id: "key-1" };
const accepted = { ok: true, accountLabel: "verified-account" } as const;

function raceFixture({ probe, withProject = false }: {
  probe: () => Promise<DeployCredentialCheck>; withProject?: boolean;
}) {
  const base = credentialTarget("host", "vendor");
  const host: LoadedDeployTarget = { ...base, descriptor: { ...base.descriptor,
    env: { tokenVars: ["PUBLISH_TOKEN"], fields: { account: "PUBLISH_ACCOUNT" } },
  }, module: { ...base.module, verifyCredential: probe } };
  const f = storeFixture([host], { withProject });
  const unexpected = () => { throw new Error("Verification must not perform another effect"); };
  const kit = createDeployHostKit({ fetchFn: unexpected, createReachability: unexpected,
    createSigV4Client: unexpected, now: () => 0, sleep: unexpected });
  const deps = { ...f.deps, resolveForPublish, crypto: webcrypto, cache: new InMemoryPublishCredentialVerificationCache(),
    clock: { nowMs: () => 0, nowIso: () => "2026-11-30T00:00:00.000Z" }, hostKit: kit,
    createDeployHostKit: unexpected, assertCredentialToken: () => {}, credentialText: ({ id }: { id: string }) => id };
  const save = () => createPublishCredential(f.deps, { workspaceId: slot.workspaceId,
    label: "Selected", connection: { providerId: slot.target, token: "synthetic-key-a" } });
  return { ...f, deps, save };
}

test("TB29: an invalidated saved-key check cannot repopulate the verification cache", async () => {
  const f = raceFixture({ probe: async () => { f.deps.cache.delete(slot); return accepted; } });
  await f.save();
  const result = await verifyPublishCredentialById(f.deps, selected);
  expect(result?.status).toBe("valid");
  const basis = await hasDefaultForPublish(f.deps, { workspaceId: slot.workspaceId, providerId: slot.target });
  if (!basis) throw new Error("Selected key disappeared");
  expect(f.deps.cache.get({ ...slot, basis })).toBeUndefined();
});

test.each([false, true])("TB29: account healing preserves readiness (project=%s)", async withProject => {
  let probes = 0;
  const f = raceFixture({ withProject, probe: async () => { probes++; return accepted; } });
  await f.save();
  const before = await hasDefaultForPublish(f.deps, { workspaceId: slot.workspaceId, providerId: slot.target });
  const result = await verifyPublishCredentialById(f.deps, selected);
  // Tovu's current host still makes this old, unguarded follow-up call.
  await healAccountLabel(f.deps, { ...selected, accountLabel: accepted.accountLabel });
  const basis = await hasDefaultForPublish(f.deps, { workspaceId: slot.workspaceId, providerId: slot.target });
  if (!basis || !before) throw new Error("Selected key disappeared");
  expect((await describeCredential(f.deps, selected))?.accountLabel).toBe(accepted.accountLabel);
  expect(basis.revision).toBe(before.revision + 1);
  expect(f.deps.cache.get({ ...slot, basis })).toEqual(result);
  expect(f.deps.cache.get({ ...slot, basis: before })).toBeUndefined();
  expect(probes).toBe(1);
});

test("TB29: a publish account probe cannot heal a key rotated while the probe was in flight", async () => {
  const f = raceFixture({ probe: async () => {
    await updatePublishCredential(f.deps, { ...selected, connection: { providerId: slot.target, token: "synthetic-key-b" } });
    return accepted;
  } });
  await f.save();
  const result = await verifyPublishCredentialById(f.deps, selected);
  const rotated = await f.site.vault.find(selected);
  await healAccountLabel(f.deps, { ...selected, accountLabel: accepted.accountLabel });
  expect(result?.status).toBe("valid");
  expect(await f.site.vault.find(selected)).toEqual(rotated);
  expect((await describeCredential(f.deps, selected))?.accountLabel).toBeNull();
  const basis = await hasDefaultForPublish(f.deps, { workspaceId: slot.workspaceId, providerId: slot.target });
  if (!basis) throw new Error("Replacement key disappeared");
  expect(f.deps.cache.get({ ...slot, basis })).toBeUndefined();
});

test("TB29: an invalidated target check cannot repopulate the verification cache", async () => {
  const f = raceFixture({ probe: async () => { f.deps.cache.delete(slot); return accepted; } });
  const basis = { id: "key", revision: 1 };
  const deps: VerifyPublishCredentialDeps = { ...f.deps, credentialSource: {
    resolve: async () => ({ ok: true, token: "synthetic-key-a", basis }),
    isConfigured: async () => ({ configured: true, basis }),
  } };
  expect((await verifyPublishCredential(deps, slot))?.status).toBe("valid");
  expect(f.deps.cache.get({ ...slot, basis })).toBeUndefined();
});

test("TB29: rotating an environment key does not inherit the previous key's verification", async () => {
  let probes = 0;
  const f = raceFixture({ probe: async () => { probes++; return accepted; } });
  const env = { PUBLISH_TOKEN: "synthetic-env-a", PUBLISH_ACCOUNT: "account-a" };
  const source = createEnvPublishCredentialSource({ ...f.deps, workspaceId: slot.workspaceId, env });
  const result = await verifyPublishCredential({ ...f.deps, credentialSource: source }, slot);
  const before = await source.isConfigured(slot);
  if (!before.configured) throw new Error("Environment key is missing");
  expect(f.deps.cache.get({ ...slot, basis: before.basis })).toEqual(result);
  env.PUBLISH_TOKEN = "synthetic-env-b";
  const after = await source.isConfigured(slot);
  if (!after.configured) throw new Error("Replacement environment key is missing");
  expect(after.basis).not.toEqual(before.basis);
  expect(f.deps.cache.get({ ...slot, basis: after.basis })).toBeUndefined();
  expect(JSON.stringify(after)).not.toContain("synthetic-env");
  expect(probes).toBe(1);
});

test.each(["resolve", "heal"])("saved-key invalidation during %s fences the eventual cache write", async phase => {
  const f = raceFixture({ probe: async () => accepted });
  await f.save();
  if (phase === "resolve") {
    f.deps.resolveForPublish = async () => {
      const resolved = await resolveForPublish(f.deps, selected);
      f.deps.cache.delete(slot);
      return resolved;
    };
  } else {
    const heal = f.repo.updateAccountLabelIfRevision.bind(f.repo);
    f.repo.updateAccountLabelIfRevision = async input => {
      const healed = await heal(input);
      f.deps.cache.delete(slot);
      return healed;
    };
  }
  const result = await verifyPublishCredentialById(f.deps, selected);
  expect(result?.status).toBe("valid");
  const basis = await hasDefaultForPublish(f.deps, { workspaceId: slot.workspaceId, providerId: slot.target });
  if (!basis) throw new Error("Selected key disappeared");
  expect(f.deps.cache.get({ ...slot, basis })).toBeUndefined();
});

test("target invalidation during credential resolution fences the eventual cache write", async () => {
  const f = raceFixture({ probe: async () => accepted });
  const basis = { id: "selected", revision: 1 };
  const result = await verifyPublishCredential({ ...f.deps, credentialSource: {
    resolve: async () => { f.deps.cache.delete(slot); return { ok: true, token: "synthetic-key", basis }; },
    isConfigured: async () => ({ configured: true, basis }),
  } }, slot);
  expect(result?.status).toBe("valid");
  expect(f.deps.cache.get({ ...slot, basis })).toBeUndefined();
});

test("an account-heal storage failure preserves the provider result on its original basis", async () => {
  const f = raceFixture({ probe: async () => accepted });
  await f.save();
  const before = await f.site.vault.find(selected);
  f.repo.updateAccountLabelIfRevision = async () => { throw new Error("private storage detail"); };
  const result = await verifyPublishCredentialById(f.deps, selected);
  expect(result).toEqual({ status: "valid", message: "host accepted this credential.",
    checkedAt: "2026-11-30T00:00:00.000Z", accountLabel: accepted.accountLabel });
  expect(f.deps.cache.get({ ...slot, basis: { id: selected.id, revision: 1 } })).toEqual(result);
  expect(await f.site.vault.find(selected)).toEqual(before);
});

test("changing an environment companion field also invalidates verification across source instances", async () => {
  const f = raceFixture({ probe: async () => accepted });
  const env = { PUBLISH_TOKEN: "synthetic-key", PUBLISH_ACCOUNT: "account-a" };
  const source = createEnvPublishCredentialSource({ ...f.deps, workspaceId: slot.workspaceId, env });
  const result = await verifyPublishCredential({ ...f.deps, credentialSource: source }, slot);
  const anotherSource = createEnvPublishCredentialSource({ ...f.deps, workspaceId: slot.workspaceId, env });
  const unchanged = await anotherSource.isConfigured(slot);
  if (!unchanged.configured) throw new Error("Environment key is missing");
  expect(f.deps.cache.get({ ...slot, basis: unchanged.basis })).toEqual(result);
  env.PUBLISH_ACCOUNT = "account-b";
  const changed = await anotherSource.isConfigured(slot);
  if (!changed.configured) throw new Error("Environment key is missing");
  expect(f.deps.cache.get({ ...slot, basis: changed.basis })).toBeUndefined();
  expect(JSON.stringify(changed)).not.toContain(env.PUBLISH_TOKEN);
  expect(JSON.stringify(changed)).not.toContain(env.PUBLISH_ACCOUNT);
});

test("cache checkpoints isolate targets and prevent an older check replacing a newer result", () => {
  const cache = new InMemoryPublishCredentialVerificationCache();
  const basis = { id: "key", revision: 1 };
  const old = { status: "invalid", message: "Old response", checkedAt: "earlier" } as const;
  const latest = { status: "valid", message: "Latest response", checkedAt: "later" } as const;
  const checkpoint = cache.checkpoint({});
  cache.delete({ ...slot, target: "another-host" });
  cache.delete({ ...slot, workspaceId: "another-workspace" });
  cache.setIfCurrent({ ...slot, basis, result: latest, checkpoint });
  expect(cache.get({ ...slot, basis })).toEqual(latest);
  cache.setIfCurrent({ ...slot, basis, result: old, checkpoint });
  expect(cache.get({ ...slot, basis })).toEqual(latest);
  expect(cache.get({ ...slot, basis: { kind: "env" } })).toBeUndefined();
});
