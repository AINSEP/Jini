import { SecretsVaultService, createVaultMetaParsers } from "@jini-ai/platform/secrets/credential-sets";
import { expect, it, vi } from "vitest";
import { VaultError, type VaultRecord, type VaultRepoPort } from "@jini-ai/core/contracts/vault";
import { MediaProviderCredentialVaultRepo, mediaVaultRecord, mediaProviderVault, mediaVaultScope, type MediaCredentialVaultPolicy } from "../provider-credential-vault.js";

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
    const service = new SecretsVaultService({ repo: reader, keyring: { activeKey: async () => ({ keyId: "k" }), derive: async () => new Uint8Array(32), deriveSigningSecret: async () => new Uint8Array(32) },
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
