import { InMemoryVaultRepo, SecretsVaultService, createVaultMetaParsers } from "@jini-ai/platform/secrets/credential-sets";
import { expect, it, vi } from "vitest";
import { VaultError, type VaultRecord, type VaultRepoPort } from "@jini-ai/core/contracts/vault";
import { MediaProviderCredentialVaultRepo, mediaVaultRecord, mediaProviderVault, mediaVaultScope, mediaVaultId, type MediaCredentialVaultPolicy } from "../provider-credential-vault.js";

it("a row whose kind, ownerKey, principalId or binding differs from the policy is refused with VaultError({code:'context'}) on list, singleton read (by the vault service), record mapping, replace and delete, never mapped to a record", async () => {
  const policy: MediaCredentialVaultPolicy = { ownerKey: "expected", legacyIds: {}, parseMeta: () => ({ baseUrl: null, model: null }) };
  const good: VaultRecord = { workspaceId: "w", id: "id", kind: "media-provider", ownerKey: "expected", principalId: null, binding: null,
    provider: "p", label: "p", isDefault: false, revision: 1, sealed: null, last4: null, tokenLength: null, meta: {}, createdAt: "now", updatedAt: "now" };
  for (const patch of [{ kind: "custom" as const }, { ownerKey: "other" }, { principalId: "p" }, { binding: "b" }]) {
    const row = { ...good, ...patch };
    const applyBatch = vi.fn(async () => []);
    const vault: VaultRepoPort = { list: async () => [row], find: async () => row, put: async () => row, patchMeta: async () => row, delete: async () => true, applyBatch };
    const repo = new MediaProviderCredentialVaultRepo({ vault, policy, idGen: { newId: () => "fresh" } });
    const reader = mediaProviderVault({ vault, providerId: "p", policy });
    // The singleton adapter delegates ownership validation to the vault service, which refuses before opening.
    const service = new SecretsVaultService({ repo: reader, keyring: { activeKey: async () => ({ keyId: "k" }) },
      sealer: { seal: async () => { throw new Error("never seals"); }, open: async () => { throw new Error("never opens"); } },
      metaParsers: createVaultMetaParsers({}), authorize: async () => {}, now: () => "now", newId: () => "id" });
    await expect(service.findOne(mediaVaultScope({ workspaceId: "w", providerId: "p", policy }))).rejects.toMatchObject({ code: "context" });
    expect(() => mediaVaultRecord({ row, policy })).toThrow(VaultError);
    await expect(repo.listByWorkspaceId({ workspaceId: "w" })).rejects.toMatchObject({ code: "context" });
    await expect(repo.replaceWorkspace({ workspaceId: "w", plan: () => ({ upserts: [], tombstoneProviderIds: [] }) })).rejects.toMatchObject({ code: "context" });
    await expect(repo.deleteByProviderIds({ workspaceId: "w", providerIds: ["p"] })).rejects.toMatchObject({ code: "context" });
    expect(applyBatch).not.toHaveBeenCalled();
  }
});

it("clearing a canonical provider deletes only that workspace’s canonical and alias credentials", async () => {
  const vault = new InMemoryVaultRepo({});
  const policy: MediaCredentialVaultPolicy = { ownerKey: "expected", legacyIds: { provider: ["alias"] }, parseMeta: () => ({ baseUrl: null, model: null }) };
  const row = (workspaceId: string, provider: string): VaultRecord => ({
    workspaceId, provider, id: `${workspaceId}-${provider}`, kind: "media-provider", ownerKey: "expected", principalId: null, binding: null,
    label: provider, isDefault: false, revision: 1, sealed: null, last4: null, tokenLength: null, meta: {}, createdAt: "old", updatedAt: "old",
  });
  expect(mediaVaultId({ providerId: "alias" })).toBe('vault:["media-provider","alias"]');
  for (const record of [row("west", "provider"), row("west", "alias"), row("west", "other"), row("east", "provider")]) {
    await vault.put({ record, expectedRevision: null });
  }
  const repo = new MediaProviderCredentialVaultRepo({ vault, policy, idGen: { newId: () => "new" } });
  await repo.deleteByProviderIds({ workspaceId: "west", providerIds: [] });
  expect((await repo.listByWorkspaceId({ workspaceId: "west" })).map(record => record.providerId).sort()).toEqual(["alias", "other", "provider"]);
  await repo.deleteByProviderIds({ workspaceId: "west", providerIds: ["provider"] });
  expect((await repo.listByWorkspaceId({ workspaceId: "west" })).map(record => record.providerId)).toEqual(["other"]);
  expect((await repo.listByWorkspaceId({ workspaceId: "east" })).map(record => record.providerId)).toEqual(["provider"]);
});


const adapterPolicy: MediaCredentialVaultPolicy = { ownerKey: "expected", legacyIds: { provider: ["alias"] },
  parseMeta: ({ meta }) => { const fields = meta as Record<string, unknown>; return {
    baseUrl: typeof fields.baseUrl === "string" ? fields.baseUrl : null,
    model: typeof fields.model === "string" ? fields.model : null,
  }; } };
function adapterRow({ patch = {} }: { patch?: Partial<VaultRecord> }): VaultRecord {
  return { workspaceId: "w", id: "stored", kind: "media-provider", ownerKey: "expected", principalId: null, binding: null,
    provider: "provider", label: "provider", isDefault: false, revision: 1,
    sealed: { keyId: "key", ciphertext: "ciphertext", nonce: "nonce", alg: "aes-256-gcm" }, last4: "1234", tokenLength: 16,
    meta: { baseUrl: "https://stored.example", model: "stored-model" }, createdAt: "2026-01-01", updatedAt: "2026-01-01", ...patch };
}

it("the singleton adapter forwards writes and reads through the real vault lifecycle", async () => {
  const vault = new InMemoryVaultRepo({});
  const adapter = mediaProviderVault({ vault, providerId: "provider", policy: adapterPolicy });
  const record = adapterRow({});
  expect(await adapter.findOne!({ workspaceId: "w", kind: "media-provider" })).toBeNull();
  expect(await adapter.put({ record, expectedRevision: null })).toEqual(record);
  expect(await adapter.find({ workspaceId: "w", id: "stored" })).toEqual(record);
  expect(await adapter.list(mediaVaultScope({ workspaceId: "w", providerId: "provider", policy: adapterPolicy }))).toEqual([record]);
  expect(await adapter.findOne!({ workspaceId: "w", kind: "media-provider" })).toEqual(record);
  const patched = await adapter.patchMeta({ workspaceId: "w", id: "stored", expectedRevision: 1,
    patch: { model: "patched" }, updatedAt: "2026-02-01" });
  expect(patched).toMatchObject({ id: "stored", revision: 2, meta: { model: "patched", baseUrl: "https://stored.example" } });
  expect(await vault.find({ workspaceId: "w", id: "stored" })).toEqual(patched);
  expect(await adapter.delete({ workspaceId: "w", id: "stored", expectedRevision: 2 })).toBe(true);
  expect(await vault.find({ workspaceId: "w", id: "stored" })).toBeNull();
});

it("the singleton adapter rejects a row returned for a different provider", async () => {
  const backing = new InMemoryVaultRepo({});
  const vault: VaultRepoPort = { ...backing, find: backing.find.bind(backing), put: backing.put.bind(backing),
    patchMeta: backing.patchMeta.bind(backing), delete: backing.delete.bind(backing),
    list: async () => [adapterRow({ patch: { provider: "foreign" } })] };
  const adapter = mediaProviderVault({ vault, providerId: "provider", policy: adapterPolicy });
  await expect(adapter.findOne!({ workspaceId: "w", kind: "media-provider" })).rejects.toMatchObject({ code: "context" });
});

it("mapping a provider-less vault row refuses ownership rather than creating a null provider key", () => {
  expect(() => mediaVaultRecord({ row: adapterRow({ patch: { provider: null } }), policy: adapterPolicy }))
    .toThrow(VaultError);
});

it.each([
  { name: "keyless", patch: { sealed: null }, tail: null, aad: 0 },
  { name: "unknown length", patch: { tokenLength: null }, tail: "", aad: 1 },
  { name: "short", patch: { tokenLength: 7, last4: null }, tail: "", aad: 1 },
  { name: "missing suffix", patch: { last4: null }, tail: "", aad: 1 },
])("mapping a $name credential withholds the safe suffix", ({ patch, tail, aad }) => {
  const record = mediaVaultRecord({ row: adapterRow({ patch }), policy: adapterPolicy });
  expect(record).toMatchObject({ providerId: "provider", keyTail: tail, aadVersion: aad });
  expect(Object.keys(record)).not.toContain("vaultRecord");
});

it.each(["keyId", "ciphertext", "nonce", "alg"] as const)("changing sealed %s clears stale token hints while preserving stored identity", async field => {
  const vault = new InMemoryVaultRepo({});
  const prior = adapterRow({ patch: { isDefault: true } });
  await vault.put({ record: prior, expectedRevision: null });
  const repo = new MediaProviderCredentialVaultRepo({ vault, policy: adapterPolicy, idGen: { newId: () => "unused" } });
  const mapped = mediaVaultRecord({ row: prior, policy: adapterPolicy });
  const replacement = { ...mapped, sealed: { ...prior.sealed!, [field]: "changed" }, updatedAt: "2026-02-01" };
  await repo.upsert(replacement);
  expect(await vault.find({ workspaceId: "w", id: "stored" })).toMatchObject({ id: "stored", isDefault: true,
    revision: 2, createdAt: "2026-01-01", updatedAt: "2026-02-01", last4: null, tokenLength: null,
    sealed: { ...prior.sealed!, [field]: "changed" } });
});

it("an unchanged prepared envelope keeps its private identity and safe token hints", async () => {
  const vault = new InMemoryVaultRepo({});
  const repo = new MediaProviderCredentialVaultRepo({ vault, policy: adapterPolicy, idGen: { newId: () => "unused" } });
  const prepared = adapterRow({});
  await repo.upsert(mediaVaultRecord({ row: prepared, policy: adapterPolicy }));
  expect(await vault.find({ workspaceId: "w", id: "stored" })).toEqual(prepared);
  await repo.upsert(mediaVaultRecord({ row: { ...prepared, updatedAt: "2026-02-01" }, policy: adapterPolicy }));
  expect(await vault.find({ workspaceId: "w", id: "stored" }))
    .toMatchObject({ revision: 2, last4: "1234", tokenLength: 16, createdAt: "2026-01-01", updatedAt: "2026-02-01" });
});

it("a freshly sealed identity cannot overwrite a different stored identity for the same provider", async () => {
  const vault = new InMemoryVaultRepo({});
  const prior = adapterRow({});
  await vault.put({ record: prior, expectedRevision: null });
  const repo = new MediaProviderCredentialVaultRepo({ vault, policy: adapterPolicy, idGen: { newId: () => "unused" } });
  const prepared = mediaVaultRecord({ row: adapterRow({ patch: { id: "raced-identity" } }), policy: adapterPolicy });
  await expect(repo.upsert(prepared)).rejects.toMatchObject({ code: "conflict" });
  expect(await vault.find({ workspaceId: "w", id: "stored" })).toEqual(prior);
  expect(await vault.find({ workspaceId: "w", id: "raced-identity" })).toBeNull();
});

it("a workspace replacement rejects an upsert from another workspace before publishing", async () => {
  const vault = new InMemoryVaultRepo({});
  const prior = adapterRow({});
  await vault.put({ record: prior, expectedRevision: null });
  const repo = new MediaProviderCredentialVaultRepo({ vault, policy: adapterPolicy, idGen: { newId: () => "unused" } });
  await expect(repo.replaceWorkspace({ workspaceId: "w", plan: () => ({
    upserts: [mediaVaultRecord({ row: adapterRow({ patch: { workspaceId: "foreign" } }), policy: adapterPolicy })],
    tombstoneProviderIds: ["provider"],
  }) })).rejects.toMatchObject({ code: "context" });
  expect(await vault.find({ workspaceId: "w", id: "stored" })).toEqual(prior);
});

it("an adapter without atomic batches refuses a replacement before reading or planning", async () => {
  const vault: VaultRepoPort = { find: async () => null, list: vi.fn(async () => []),
    put: async () => { throw new Error("unexpected write"); }, patchMeta: async () => { throw new Error("unexpected patch"); }, delete: async () => false };
  const repo = new MediaProviderCredentialVaultRepo({ vault, policy: adapterPolicy, idGen: { newId: () => "unused" } });
  const plan = vi.fn(() => ({ upserts: [], tombstoneProviderIds: [] }));
  await expect(repo.replaceWorkspace({ workspaceId: "w", plan })).rejects.toMatchObject({ code: "invalid-record" });
  expect(vault.list).not.toHaveBeenCalled();
  expect(plan).not.toHaveBeenCalled();
});

it("deleting an alias or an absent provider leaves the canonical row intact", async () => {
  const vault = new InMemoryVaultRepo({});
  const prior = adapterRow({});
  const alias = adapterRow({ patch: { id: "legacy", provider: "alias", label: "alias" } });
  await vault.put({ record: prior, expectedRevision: null });
  await vault.put({ record: alias, expectedRevision: null });
  const repo = new MediaProviderCredentialVaultRepo({ vault, policy: adapterPolicy, idGen: { newId: () => "unused" } });
  await repo.deleteByProviderIds({ workspaceId: "w", providerIds: ["alias", "missing"] });
  expect(await vault.find({ workspaceId: "w", id: "legacy" })).toBeNull();
  expect(await vault.find({ workspaceId: "w", id: "stored" })).toEqual(prior);
});


it("a keyless DTO receives a new identity and never invents hints on an unprepared envelope", async () => {
  const vault = new InMemoryVaultRepo({});
  const repo = new MediaProviderCredentialVaultRepo({ vault, policy: adapterPolicy, idGen: { newId: () => "allocated" } });
  const dto = { workspaceId: "w", providerId: "provider", baseUrl: null, model: null, sealed: null,
    keyTail: null, aadVersion: 0, createdAt: "2026-01-01", updatedAt: "2026-01-01" };
  await repo.upsert(dto);
  expect(await vault.find({ workspaceId: "w", id: "allocated" })).toMatchObject({ revision: 1, sealed: null,
    isDefault: false, last4: null, tokenLength: null });
  await repo.upsert({ ...dto, sealed: adapterRow({}).sealed, keyTail: "1234", aadVersion: 1, updatedAt: "2026-02-01" });
  expect(await vault.find({ workspaceId: "w", id: "allocated" })).toMatchObject({ revision: 2,
    sealed: adapterRow({}).sealed, last4: null, tokenLength: null });
  await repo.upsert({ ...dto, updatedAt: "2026-03-01" });
  expect(await vault.find({ workspaceId: "w", id: "allocated" })).toMatchObject({ revision: 3, sealed: null,
    last4: null, tokenLength: null });
});
