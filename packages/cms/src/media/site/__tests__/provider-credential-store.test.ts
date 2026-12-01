import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryVaultRepo, SecretsVaultService, createVaultMetaParsers } from "@jini-ai/platform/secrets/credential-sets";
import { describe, expect, it, vi } from "vitest";
import type { MediaProviderCredentialRepoPort } from "../provider-credential-contracts.js";
import type { MediaProviderCredentialSaveDeps, MediaProviderCredentialResolveDeps, MediaProviderCredentialRowDeps } from "../provider-credential-store.js";
import { getMediaProviderCredentials, mediaProviderSetRevision, saveMediaProviderCredentials, resolveMediaProviderCredential, MediaProviderCredentialStaleError, MediaProviderCredentialValidationError, MediaProviderCredentialSecretStoreUnconfiguredError, patchMediaProvider } from "../provider-credential-store.js";
import type { VaultRecord, VaultRepoPort } from "@jini-ai/core/contracts/vault";
import type { MediaCredentialVaultPolicy } from "../provider-credential-vault.js";
import { MediaProviderCredentialVaultRepo, mediaProviderVault, mediaVaultRecord, mediaVaultScope } from "../provider-credential-vault.js";

import { applyMediaProviderChanges } from "../provider-credential-batch.js";

const vaultPolicy: MediaCredentialVaultPolicy = { ownerKey: "test", legacyIds: { canonical: ["legacy"] },
  parseMeta: ({ meta }) => { const m = meta as Record<string, unknown>; return {
    baseUrl: typeof m.baseUrl === "string" ? m.baseUrl : null, model: typeof m.model === "string" ? m.model : null }; } };
const row = (provider: string): VaultRecord => ({ workspaceId: "w", id: provider, kind: "media-provider", ownerKey: "test",
  principalId: null, binding: null, provider, label: provider, meta: { baseUrl: null, model: null }, sealed: { keyId: "k", ciphertext: provider, nonce: "n", alg: "a" },
  last4: null, tokenLength: null, isDefault: false, revision: 1, createdAt: "old", updatedAt: "old" });
const sha256Hex = ({ text }: { text: string }) => text;
const legacy = { ...row("legacy"), sealed: { keyId: "k", alg: "aes-256-gcm", nonce: "AwMDAwMDAwMDAwMD", ciphertext: "XtzCczNjOztYemE6gi+LeZ9ZzYTR7LYNg0DFHYCtNywiYNqJ21DCqQ==" } };

function setup(rows: VaultRecord[]) {
  const prepare = vi.fn(async () => row("canonical"));
  const findOne = vi.fn(async () => ({ summary: { ...row("legacy"), configured: true }, payload: { apiKey: "secret" } }));
  const vault: VaultRepoPort = { list: vi.fn(async q => rows.filter(r => q.provider === undefined || r.provider === q.provider)),
    find: async () => null, put: async () => { throw new Error("unexpected put"); }, patchMeta: async () => { throw new Error("unexpected patch"); }, delete: async () => false };
  let records = rows.map(r => mediaVaultRecord({ row: r, policy: vaultPolicy }));
  const repo: MediaProviderCredentialRepoPort = { vault, listByWorkspaceId: async () => records, upsert: async () => {}, deleteByProviderIds: async () => {},
    replaceWorkspace: vi.fn(async ({ plan }) => { const next = plan({ existing: records }); records = [...next.upserts]; return records; }) };
  const deps: MediaProviderCredentialRowDeps & MediaProviderCredentialResolveDeps = { repo, vaultPolicy, sha256Hex,
    idGen: { newId: () => "fresh-canonical" },
    builtInProviderIds: new Set(["canonical"]), credentialPolicy: { assertCredentialFreeField: () => {}, normalizeCredentialToken: ({ value }) => String(value) },
    credentialInputMessage: () => undefined, storageMessage: "storage", createVault: () => ({ prepare, findOne }),
    clock: { nowMs: () => Date.parse("2026-01-01") }, keyring: { activeKey: async () => ({ keyId: "k" }), derive: async () => new Uint8Array(), deriveSigningSecret: async () => new Uint8Array() },
    sealer: { seal: async () => row("canonical").sealed!, open: async () => "secret" } };
  return { deps, repo, prepare, findOne, records: () => records, vault };
}

describe("media credential set", () => {
  it("revision mismatch compares the locked snapshot and leaves the map untouched", async () => {
    const s = setup([row("canonical")]);
    const revision = mediaProviderSetRevision({ records: s.records(), sha256Hex });
    const before = s.records();
    s.repo.replaceWorkspace = vi.fn(async ({ plan }) => { const changed = before.map(r => ({ ...r, updatedAt: "new" })); plan({ existing: changed }); return changed; });
    await expect(saveMediaProviderCredentials({ deps: s.deps, input: { workspaceId: "w", providers: { canonical: { model: "new" } } } }, { expectedRevision: revision })).rejects.toBeInstanceOf(MediaProviderCredentialStaleError);
    expect(s.records()).toBe(before);
  });
  it("canonical unreadable row never opens a legacy row", async () => {
    const s = setup([row("canonical"), row("legacy")]);
    s.findOne.mockRejectedValue(new Error("unreadable"));
    await expect(resolveMediaProviderCredential({ deps: s.deps, workspaceId: "w", providerId: "canonical" })).rejects.toThrow("unreadable");
    expect(s.findOne).toHaveBeenCalledTimes(1);
    expect(s.findOne).toHaveBeenCalledWith(expect.objectContaining({ provider: "canonical" }));
  });
  it("metadata-only canonicalization reseals under the new identity", async () => {
    const vault = new InMemoryVaultRepo({});
    await vault.put({ record: legacy, expectedRevision: null });
    const repo = new MediaProviderCredentialVaultRepo({ vault, policy: vaultPolicy, idGen: { newId: () => "repo-fallback" } });
    const keyring = { activeKey: async () => ({ keyId: "k" }), derive: async () => new Uint8Array(32).fill(7), deriveSigningSecret: async () => new Uint8Array(32) };
    const sealer = new AesGcmSecretSealer({ keyring }, { randomBytesFn: ({ byteLength }) => new Uint8Array(byteLength).fill(4) });
    const deps: MediaProviderCredentialSaveDeps = { ...setup([]).deps, repo, keyring, sealer,
      createVault: ({ repo }) => new SecretsVaultService({
        repo: repo.vault!, keyring, sealer, metaParsers: createVaultMetaParsers({}), authorize: async () => {}, now: () => "now", newId: () => "id",
      }),
    };
    await saveMediaProviderCredentials({ deps, input: { workspaceId: "w", providers: { canonical: { model: "next" } } } });
    const [canonical] = await vault.list(mediaVaultScope({ workspaceId: "w", providerId: "canonical", policy: vaultPolicy }));
    expect(canonical).toMatchObject({ id: "fresh-canonical", provider: "canonical", revision: 1, meta: { baseUrl: null, model: "next" } });
    expect(canonical?.sealed?.ciphertext).not.toBe(legacy.sealed.ciphertext);
    expect(await resolveMediaProviderCredential({ deps, workspaceId: "w", providerId: "canonical" })).toEqual({ apiKey: "fixture-key", baseUrl: null, model: "next" });
  });
});


it("opens a legacy credential under its stored identity and existing AAD", async () => {
  const s = setup([legacy]);
  const keyring = { activeKey: async () => ({ keyId: "k" }), derive: async () => new Uint8Array(32).fill(7), deriveSigningSecret: async () => new Uint8Array(32) };
  const sealer = new AesGcmSecretSealer({ keyring });
  const open = vi.spyOn(sealer, "open");
  const deps = { ...s.deps, sealer, createVault: ({ repo }: Parameters<MediaProviderCredentialResolveDeps["createVault"]>[0]) => new SecretsVaultService({
    repo: repo.vault!, keyring, sealer, metaParsers: createVaultMetaParsers({}), authorize: async () => {}, now: () => "now", newId: () => "id",
  }) };
  expect(await resolveMediaProviderCredential({ deps, workspaceId: "w", providerId: "canonical" })).toEqual({ apiKey: "fixture-key", baseUrl: null, model: null });
  expect(open).toHaveBeenCalledWith({ sealed: legacy.sealed }, { aad: 'secrets-vault:v1:["w","legacy","media-provider","test",null,null]' });
});


it("the singleton adapter delegates ownership validation to the vault service", async () => {
  const s = setup([]);
  const stored = { ...row("canonical"), ownerKey: "foreign" };
  vi.mocked(s.vault.list).mockResolvedValue([stored]);
  const vault = mediaProviderVault({ vault: s.vault, providerId: "canonical", policy: vaultPolicy });
  expect(await vault.findOne!({ workspaceId: "w", kind: "media-provider", ownerKey: "test", principalId: null })).toBe(stored);
});

it("marker reads collapse legacy ids without decrypting, with the canonical row taking precedence", async () => {
  const prior = { ...legacy, meta: { model: "old-model" }, tokenLength: 16, last4: "9876" };
  const newRow = { ...row("canonical"), sealed: null, meta: { model: "better-model" } };
  const lookup = async (rows: VaultRecord[]) => {
    const s = setup(rows);
    const view = await getMediaProviderCredentials({ deps: s.deps, workspaceId: "w" });
    expect(s.findOne.mock.calls).toEqual([]);
    return view;
  };
  expect(await lookup([prior])).toEqual({ canonical: { model: "old-model", apiKeyConfigured: true,
    apiKeyHint: { length: 16, last4: "9876" }, apiKeyTail: "9876" } });
  expect(await lookup([prior, newRow])).toEqual({ canonical: { model: "better-model" } });
});

it("no canonical or legacy row returns null without opening a credential", async () => {
  const s = setup([]);
  expect(await resolveMediaProviderCredential({ deps: s.deps, workspaceId: "w", providerId: "canonical" })).toBeNull();
  expect(s.findOne.mock.calls).toEqual([]);
});

it("a malformed credential edit never prepares secrets or changes the stored set", async () => {
  const s = setup([row("canonical")]);
  type Providers = Parameters<typeof saveMediaProviderCredentials>[0]["input"]["providers"];
  const choices: Array<[unknown, string]> = [
    [[], "providers must be an object keyed by provider id"],
    [{ canonical: null }, 'provider "canonical" must be an object'],
    [{ unknown: {} }, 'unknown media provider "unknown"'],
    [{ canonical: { apiKey: 7 } }, 'apiKey for "canonical" must be a string'],
    [{ canonical: { model: "x".repeat(2049) } }, 'model for "canonical" exceeds 2048 characters'],
  ];
  for (const [providers, diagnostic] of choices) {
    const failed = saveMediaProviderCredentials({ deps: s.deps, input: { workspaceId: "w", providers: providers as Providers } });
    await expect(failed).rejects.toBeInstanceOf(MediaProviderCredentialValidationError);
    await expect(failed).rejects.toThrow(diagnostic);
  }
  expect(s.prepare.mock.calls).toEqual([]);
  expect(vi.mocked(s.repo.replaceWorkspace).mock.calls).toEqual([]);
  expect(s.records().map(record => [record.providerId, record.sealed])).toEqual([["canonical", row("canonical").sealed]]);
});

it("batch rejects duplicate and overlapping ids, including canonical removal with a legacy removal", async () => {
  const s = setup([row("canonical")]);
  for (const changes of [
    { removes: ["canonical", "legacy"], patches: [] },
    { removes: [], patches: [{ providerId: "canonical", fields: { model: "first" } }, { providerId: "canonical", fields: { model: "second" } }] },
    { removes: ["canonical"], patches: [{ providerId: "canonical", fields: { model: "first" } }] },
  ]) {
    const call = applyMediaProviderChanges({ deps: s.deps, workspaceId: "w", ...changes });
    await expect(call).rejects.toBeInstanceOf(MediaProviderCredentialValidationError);
    await expect(call).rejects.toThrow("provider changes must not contain duplicate or overlapping ids");
  }
  expect(s.prepare.mock.calls).toEqual([]);
  expect(vi.mocked(s.repo.replaceWorkspace).mock.calls).toEqual([]);
});


it.each([
  { name: "policy refusal", recognized: true }, { name: "unexpected failure", recognized: false },
])("credential policy propagates a $name without changing credentials", async ({ recognized }) => {
  const s = setup([row("canonical")]);
  const failure = new Error("policy backend offline");
  const before = s.records();
  s.deps.credentialPolicy = { ...s.deps.credentialPolicy, assertCredentialFreeField: () => { throw failure; } };
  s.deps.credentialInputMessage = ({ error }) => error === failure && recognized ? "Provider id is not permitted" : undefined;
  const call = saveMediaProviderCredentials({ deps: s.deps, input: { workspaceId: "w", providers: { canonical: {} } } });
  if (recognized) {
    await expect(call).rejects.toBeInstanceOf(MediaProviderCredentialValidationError);
    await expect(call).rejects.toThrow("Provider id is not permitted");
  } else await expect(call).rejects.toBe(failure);
  expect(s.prepare).not.toHaveBeenCalled();
  expect(s.repo.replaceWorkspace).not.toHaveBeenCalled();
  expect(s.records()).toBe(before);
});

it("marker views omit unknown-length hints and hide the suffix of short tokens", async () => {
  const s = setup([]);
  const unknown = mediaVaultRecord({ row: { ...row("unknown"), tokenLength: null }, policy: vaultPolicy });
  // A legacy row may retain a suffix hint; short-token reads must still withhold it.
  const short = mediaVaultRecord({ row: { ...row("short"), tokenLength: 7, last4: "tail", meta: { baseUrl: "https://short.example" } }, policy: vaultPolicy });
  const { vaultRecord: _private, ...historical } = unknown;
  s.deps.repo.listByWorkspaceId = async () => [historical, short];
  expect(await getMediaProviderCredentials({ deps: s.deps, workspaceId: "w" })).toEqual({
    unknown: { apiKeyConfigured: true },
    short: { baseUrl: "https://short.example", apiKeyConfigured: true, apiKeyHint: { length: 7, last4: null } },
  });
  expect(s.findOne).not.toHaveBeenCalled();
});

it("revision markers use legacy provider identity when private vault context is absent", () => {
  const { vaultRecord: _private, ...historical } = mediaVaultRecord({ row: row("canonical"), policy: vaultPolicy });
  expect(mediaProviderSetRevision({ records: [historical], sha256Hex })).toBe('mp1-[["canonical",0,"old"]]');
});

it.each(["seal", "migrate", "read"] as const)("%s maps a vault storage failure to the supplied safe storage error", async mode => {
  const s = setup([row("legacy")]);
  const before = s.records();
  s.deps.createVault = ({ storageError }) => ({
    prepare: async () => { throw storageError(); },
    findOne: async () => {
      if (mode === "read") throw storageError();
      return s.findOne();
    },
  });
  const call = mode === "read"
    ? resolveMediaProviderCredential({ deps: s.deps, workspaceId: "w", providerId: "canonical" })
    : saveMediaProviderCredentials({ deps: s.deps, input: { workspaceId: "w",
      providers: { canonical: mode === "seal" ? { apiKey: "new-private-key" } : { model: "new-model" } } } });
  await expect(call).rejects.toBeInstanceOf(MediaProviderCredentialSecretStoreUnconfiguredError);
  await expect(call).rejects.toThrow("storage");
  expect(s.repo.replaceWorkspace).not.toHaveBeenCalled();
  expect(s.records()).toBe(before);
});

it("a missing vault refuses both new key preparation and credential resolution", async () => {
  const s = setup([row("canonical")]);
  const { vault: _vault, ...withoutVault } = s.repo;
  const repo: MediaProviderCredentialRepoPort = withoutVault;
  const deps: MediaProviderCredentialRowDeps & MediaProviderCredentialResolveDeps = { ...s.deps, repo };
  const save = saveMediaProviderCredentials({ deps, input: { workspaceId: "w", providers: { canonical: { apiKey: "new-key" } } } });
  await expect(save).rejects.toBeInstanceOf(MediaProviderCredentialSecretStoreUnconfiguredError);
  await expect(save).rejects.toThrow("storage");
  const read = resolveMediaProviderCredential({ deps, workspaceId: "w", providerId: "canonical" });
  await expect(read).rejects.toBeInstanceOf(MediaProviderCredentialSecretStoreUnconfiguredError);
  await expect(read).rejects.toThrow("storage");
  expect(s.prepare).not.toHaveBeenCalled();
  expect(s.repo.replaceWorkspace).not.toHaveBeenCalled();
});

it("a metadata-only save without a vault preserves an existing keyless row", async () => {
  const s = setup([{ ...row("canonical"), sealed: null }]);
  const { vault: _vault, ...repo } = s.repo;
  expect(await saveMediaProviderCredentials({ deps: { ...s.deps, repo }, input: {
    workspaceId: "w", providers: { canonical: { model: "  new-model  ", baseUrl: "  " } },
  } })).toEqual({ canonical: { model: "new-model" } });
  expect(s.records()).toMatchObject([{ providerId: "canonical", sealed: null, model: "new-model", baseUrl: null }]);
  expect(s.findOne).not.toHaveBeenCalled();
});

it("a keyless legacy row is not migrated into a newly configured canonical provider", async () => {
  const s = setup([{ ...row("legacy"), sealed: null }]);
  s.deps.createVault = () => ({ prepare: s.prepare, findOne: async () => null });
  await expect(saveMediaProviderCredentials({ deps: s.deps, input: {
    workspaceId: "w", providers: { canonical: { model: "updated" } },
  } })).rejects.toThrow("Enter a token. Spaces alone are not a token.");
  expect(s.prepare).not.toHaveBeenCalled();
  expect(s.records()).toMatchObject([{ providerId: "legacy", sealed: null }]);
});

it("an exact nonlegacy credential resolves without alias probing and retains its stored metadata", async () => {
  const s = setup([row("plugin-vendor")]);
  s.deps.vaultPolicy = { ...vaultPolicy, legacyIds: {} };
  const scope = { workspaceId: "w", kind: "media-provider" as const, ownerKey: "test",
    principalId: null, binding: null, provider: "plugin-vendor" };
  const findOne = vi.fn<ReturnType<MediaProviderCredentialResolveDeps["createVault"]>["findOne"]>(async input => {
    expect(input).toEqual(scope);
    return { summary: { ...row("plugin-vendor"), configured: true, meta: { baseUrl: "https://api.example", model: "custom" } },
      payload: { apiKey: "plugin-secret" } };
  });
  s.deps.createVault = () => ({ prepare: s.prepare, findOne });
  expect(await resolveMediaProviderCredential({ deps: s.deps, workspaceId: "w", providerId: "plugin-vendor" }))
    .toEqual({ apiKey: "plugin-secret", baseUrl: "https://api.example", model: "custom" });
  expect(findOne).toHaveBeenCalledExactlyOnceWith(scope);
  expect(s.vault.list).not.toHaveBeenCalled();
});

it("a credential payload without a string key fails closed", async () => {
  const s = setup([row("canonical")]);
  s.deps.createVault = () => ({ prepare: s.prepare, findOne: async () => ({
    summary: { ...row("canonical"), configured: true }, payload: { apiKey: 42 },
  }) });
  const read = resolveMediaProviderCredential({ deps: s.deps, workspaceId: "w", providerId: "canonical" });
  await expect(read).rejects.toBeInstanceOf(MediaProviderCredentialSecretStoreUnconfiguredError);
  await expect(read).rejects.toThrow("storage");
});

it("a one-provider patch preserves omitted metadata and explicitly clears an empty field", async () => {
  const s = setup([{ ...row("canonical"), meta: { model: "saved-model", baseUrl: "https://saved.example" } }]);
  const result = await patchMediaProvider({ deps: s.deps, workspaceId: "w", providerId: "canonical", fields: { baseUrl: "" } });
  expect(result.providers).toEqual({ canonical: { model: "saved-model", apiKeyConfigured: true } });
  expect(s.records()).toMatchObject([{ model: "saved-model", baseUrl: null, sealed: row("canonical").sealed }]);
  expect(s.prepare).not.toHaveBeenCalled();
});

it("a first-key patch does not invent model or endpoint metadata for an absent provider", async () => {
  const s = setup([]);
  expect(await s.repo.listByWorkspaceId({ workspaceId: 'w' })).toEqual([]);
  const result = await patchMediaProvider({ deps: s.deps, workspaceId: 'w', providerId: 'canonical', fields: { apiKey: 'new-private-key' } });
  expect(result.providers).toEqual({ canonical: { apiKeyConfigured: true } });
  const stored = await s.repo.listByWorkspaceId({ workspaceId: 'w' });
  expect(stored).toMatchObject([{ providerId: 'canonical', baseUrl: null, model: null, sealed: row('canonical').sealed }]);
  expect(s.prepare).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'w', kind: 'media-provider', ownerKey: 'test',
    principalId: null, binding: null, provider: 'canonical', id: 'fresh-canonical', expectedRevision: null,
    label: 'canonical', meta: { baseUrl: null, model: null }, payload: { apiKey: 'new-private-key' }, hintToken: 'new-private-key' });
});

it("an empty patch keeps null metadata absent from the credential read model", async () => {
  const s = setup([row('canonical')]);
  const result = await patchMediaProvider({ deps: s.deps, workspaceId: 'w', providerId: 'canonical', fields: {} });
  expect(result.providers).toEqual({ canonical: { apiKeyConfigured: true } });
  expect(await s.repo.listByWorkspaceId({ workspaceId: 'w' }))
    .toMatchObject([{ providerId: 'canonical', baseUrl: null, model: null, sealed: row('canonical').sealed }]);
  expect(s.prepare).not.toHaveBeenCalled();
});

it("an explicit model patch replaces the stored model and an empty model clears it", async () => {
  const s = setup([{ ...row('canonical'), meta: { model: 'saved-model', baseUrl: 'https://saved.example' } }]);
  const updated = await patchMediaProvider({ deps: s.deps, workspaceId: 'w', providerId: 'canonical', fields: { model: 'next-model' } });
  expect(updated.providers).toEqual({ canonical: { baseUrl: 'https://saved.example', model: 'next-model', apiKeyConfigured: true } });
  expect(await s.repo.listByWorkspaceId({ workspaceId: 'w' }))
    .toMatchObject([{ providerId: 'canonical', baseUrl: 'https://saved.example', model: 'next-model' }]);
  const cleared = await patchMediaProvider({ deps: s.deps, workspaceId: 'w', providerId: 'canonical', fields: { model: '' } });
  expect(cleared.providers).toEqual({ canonical: { baseUrl: 'https://saved.example', apiKeyConfigured: true } });
  expect(await s.repo.listByWorkspaceId({ workspaceId: 'w' }))
    .toMatchObject([{ providerId: 'canonical', baseUrl: 'https://saved.example', model: null, sealed: row('canonical').sealed }]);
  expect(s.prepare).not.toHaveBeenCalled();
});


it("saving a new key prepares a fresh scoped identity and trims optional metadata", async () => {
  const s = setup([]);
  const result = await saveMediaProviderCredentials({ deps: s.deps, input: { workspaceId: "w", providers: {
    canonical: { apiKey: "new-private-key", baseUrl: "  https://new.example  ", model: "  new-model  " },
  } } });
  expect(s.prepare).toHaveBeenCalledExactlyOnceWith({ workspaceId: "w", kind: "media-provider", ownerKey: "test",
    principalId: null, binding: null, provider: "canonical", id: "fresh-canonical", expectedRevision: null,
    label: "canonical", meta: { baseUrl: "https://new.example", model: "new-model" },
    payload: { apiKey: "new-private-key" }, hintToken: "new-private-key" });
  expect(result).toEqual({ canonical: { baseUrl: "https://new.example", model: "new-model", apiKeyConfigured: true } });
  expect(s.records()).toMatchObject([{ createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
  expect(JSON.stringify(result)).not.toContain("new-private-key");
});

it("an empty submitted key retains the canonical envelope while normalizing blank metadata", async () => {
  const s = setup([row("canonical")]);
  expect(await saveMediaProviderCredentials({ deps: s.deps, input: { workspaceId: "w", providers: {
    canonical: { apiKey: "", model: "  " },
  } } })).toEqual({ canonical: { apiKeyConfigured: true } });
  expect(s.records()).toMatchObject([{ sealed: row("canonical").sealed, createdAt: "old", model: null, baseUrl: null }]);
  expect(s.prepare).not.toHaveBeenCalled();
  expect(s.findOne).not.toHaveBeenCalled();
});

it.each([
  { name: "exact registered id", heldId: "plugin", accepted: true },
  { name: "registry miss", heldId: null, accepted: false },
  { name: "alias returned by registry", heldId: "other", accepted: false },
])("plugin metadata save requires an $name", async ({ heldId, accepted }) => {
  const s = setup([row("plugin")]);
  const findProvider = vi.fn<NonNullable<MediaProviderCredentialSaveDeps["providerCatalog"]>["findProvider"]>(
    ({ id }) => heldId === null ? null : { id: id === "plugin" ? heldId : "unrelated" });
  s.deps.providerCatalog = { findProvider };
  const call = saveMediaProviderCredentials({ deps: s.deps, input: { workspaceId: "w", providers: { plugin: { model: "custom" } } } });
  if (accepted) {
    expect(await call).toEqual({ plugin: { model: "custom", apiKeyConfigured: true } });
    expect(s.records()).toMatchObject([{ providerId: "plugin", model: "custom" }]);
  } else {
    await expect(call).rejects.toThrow('unknown media provider "plugin"');
    expect(s.repo.replaceWorkspace).not.toHaveBeenCalled();
    expect(s.records()).toMatchObject([{ providerId: "plugin", model: null }]);
  }
  expect(findProvider).toHaveBeenCalledExactlyOnceWith({ id: "plugin" });
  expect(s.prepare).not.toHaveBeenCalled();
});

it("a resolved keyless canonical credential returns null and never falls back to its legacy key", async () => {
  const s = setup([{ ...row("canonical"), sealed: null }, row("legacy")]);
  const findOne = vi.fn<ReturnType<MediaProviderCredentialResolveDeps["createVault"]>["findOne"]>(async () => ({
    summary: { ...row("canonical"), configured: false }, payload: null,
  }));
  s.deps.createVault = () => ({ prepare: s.prepare, findOne });
  expect(await resolveMediaProviderCredential({ deps: s.deps, workspaceId: "w", providerId: "canonical" })).toBeNull();
  expect(findOne).toHaveBeenCalledExactlyOnceWith({ workspaceId: "w", kind: "media-provider", ownerKey: "test",
    principalId: null, binding: null, provider: "canonical" });
});
