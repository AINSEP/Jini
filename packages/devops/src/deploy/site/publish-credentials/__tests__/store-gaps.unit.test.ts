import { expect, it, vi } from "vitest";
import type { SecretsVaultService } from "@jini-ai/core/contracts/site/secrets-credential-sets";
import { VaultError, type VaultSummary } from "@jini-ai/core/contracts/vault";
import { buildVaultAad } from "@jini-ai/platform/secrets/credential-sets";
import { createPublishCredential, decryptRecord, describeCredential, inventory, listPublishCredentials, scopeOfRow, updatePublishCredential,
  PublishCredentialDuplicateLabelError, PublishCredentialNotFoundError, PublishCredentialSecretStoreUnconfiguredError, type PublishCredentialWriteDeps } from "../store.js";
import { PublishCredentialValidationError } from "../store-validation.js";
import { credentialTarget, storeFixture } from "./store-fixture.js";

const workspaceId = "site";
const input = { workspaceId, label: "Selected", connection: { providerId: "docs", token: "original-token-1234" } };

/** Faults are injected at the host-bound vault service; store decisions and persistence stay real. */
function interceptVault({ deps, configure }: { deps: PublishCredentialWriteDeps; configure: (service: SecretsVaultService) => void }): void {
  const binding = deps.repo.credentialVault;
  if (!binding) throw new Error("fixture requires a vault binding");
  const open = binding.open;
  vi.spyOn(binding, "open").mockImplementation((required, optional) => {
    const service = open(required, optional);
    configure(service);
    return service;
  });
}

it("scope lookup uses the first scope for an unknown row and refuses an empty host scope list", () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  expect(scopeOfRow(f.deps, { workspaceId, row: { workspaceId: "unrecognized" } })).toEqual({ deps: f.deps, workspaceId, scope: "site" });
  const deps = { ...f.deps, credentialScopes: () => [] };
  expect(() => scopeOfRow(deps, { workspaceId, row: { workspaceId } })).toThrow("Publish credential has no storage scope");
});

it("inventory rejects foreign workspaces and non-credential kinds from a host list port", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, input);
  const stored = await f.site.vault.find({ workspaceId, id: "key-1" });
  if (!stored) throw new Error("fixture credential missing");
  const { sealed: _sealed, ...metadata } = stored;
  const good: VaultSummary = { ...metadata, configured: true };
  interceptVault({ deps: f.deps, configure: service => {
    vi.spyOn(service, "list").mockImplementation(async ({ kind }) => kind === "vendor" ? [
      { ...good, id: "foreign-workspace", workspaceId: "other" }, good,
      { ...good, id: "foreign-kind", kind: "source-control" },
      { ...good, id: "foreign-owner", ownerKey: "other" },
      { ...good, id: "foreign-principal", principalId: "other" },
      { ...good, id: "foreign-binding", binding: "other" },
      { ...good, id: "unconfigured", configured: false },
    ] : []);
  } });
  expect(await inventory({ deps: f.deps, workspaceId })).toEqual([good]);
  expect(f.site.sealer.open).not.toHaveBeenCalled();
});

it("legacy custom inventory derives its vendor from the compatible host without inventing a token hint", async () => {
  const f = storeFixture([credentialTarget("docs", "docs-vendor")]);
  const identity = { ...f.repo.credentialVault.scope({ workspaceId, kind: "custom" }), id: "legacy" };
  const sealed = await f.site.sealer.seal({ key: { keyId: "site-key" }, aad: buildVaultAad(identity), plaintext: JSON.stringify({ token: "legacy-token" }) });
  await f.site.vault.put({ expectedRevision: null, record: { ...identity, provider: null, label: "Legacy", meta: { credentialType: "custom", worksFor: ["docs"], category: "api" }, sealed,
    isDefault: false, revision: 1, last4: null, tokenLength: null, createdAt: "created", updatedAt: "updated" } });
  expect(await listPublishCredentials(f.deps, { workspaceId })).toEqual([{
    id: "legacy", providerId: "docs", vendorId: "docs-vendor", label: "Legacy", configured: true, credentialType: "custom", worksFor: ["docs"],
    publishHosts: ["docs"], defaultFor: ["docs"], isDefault: true, tokenTail: "", tokenHint: null, accountLabel: null, createdAt: "created", updatedAt: "updated",
  }]);
  expect(await describeCredential(f.deps, { workspaceId, id: "absent" })).toBeNull();
  expect(f.site.sealer.open).not.toHaveBeenCalled();
});

it("duplicate project labels give project-specific recovery without replacing the saved key", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")], { withProject: true });
  await createPublishCredential(f.deps, input);
  const before = await f.project.vault.find({ workspaceId: "project", id: "key-1" });
  const attempt = createPublishCredential(f.deps, input);
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialDuplicateLabelError);
  await expect(attempt).rejects.toThrow("Your project already has a key named 'Selected'. Use it here, or pick another name.");
  expect(await f.project.vault.find({ workspaceId: "project", id: "key-1" })).toEqual(before);
  expect(await f.project.vault.find({ workspaceId: "project", id: "key-2" })).toBeNull();
});

it("a project create conflict keeps its host-provided duplicate message", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  class ProjectCreateConflict extends Error {}
  const deps = { ...f.deps, ProjectKeyCreateConflictError: ProjectCreateConflict };
  const failure = new ProjectCreateConflict("A shared key already has this label");
  interceptVault({ deps, configure: service => { vi.spyOn(service, "put").mockRejectedValue(failure); } });
  const attempt = createPublishCredential(deps, input);
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialDuplicateLabelError);
  await expect(attempt).rejects.toThrow("A shared key already has this label");
  expect(await f.site.vault.find({ workspaceId, id: "key-1" })).toBeNull();
});

it("a database unique violation is mapped to a duplicate label before attempting a revision lookup", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  interceptVault({ deps: f.deps, configure: service => { vi.spyOn(service, "put").mockRejectedValue(Object.assign(new Error("duplicate"), { code: "23505" })); } });
  const find = vi.spyOn(f.site.vault, "find");
  const attempt = createPublishCredential(f.deps, input);
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialDuplicateLabelError);
  await expect(attempt).rejects.toThrow("a 'docs' credential labeled 'Selected' already exists in this workspace");
  expect(find).not.toHaveBeenCalled();
  expect(await f.site.vault.list({ workspaceId, kind: "vendor", ownerKey: "assistant", principalId: null })).toEqual([]);
});

it.each([new Error("unexpected write failure"), new VaultError({ code: "invalid-record" }), "write refused"])("non-conflict write failures propagate unchanged (%s)", async failure => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  interceptVault({ deps: f.deps, configure: service => { vi.spyOn(service, "put").mockRejectedValue(failure); } });
  await expect(createPublishCredential(f.deps, input)).rejects.toBe(failure);
  expect(await f.site.vault.find({ workspaceId, id: "key-1" })).toBeNull();
});

it("a vendor move with an unchanged label cannot overwrite the destination vendor's credential", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor-a"), credentialTarget("archive", "vendor-b")]);
  await createPublishCredential(f.deps, input);
  await createPublishCredential(f.deps, { ...input, connection: { providerId: "archive", token: "destination-token" } });
  const before = await f.site.vault.find({ workspaceId, id: "key-1" });
  const destination = await f.site.vault.find({ workspaceId, id: "key-2" });
  const attempt = updatePublishCredential(f.deps, { workspaceId, id: "key-1", connection: { providerId: "archive", token: "new-token" } });
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialDuplicateLabelError);
  await expect(attempt).rejects.toThrow("a 'archive' credential labeled 'Selected' already exists in this workspace");
  expect(await f.site.vault.find({ workspaceId, id: "key-1" })).toEqual(before);
  expect(await f.site.vault.find({ workspaceId, id: "key-2" })).toEqual(destination);
});

it.each([null, "bad", []])("invalid replacement connection %j leaves the saved credential intact", async connection => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, input);
  const before = await f.site.vault.find({ workspaceId, id: "key-1" });
  const attempt = updatePublishCredential(f.deps, { workspaceId, id: "key-1", connection });
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialValidationError);
  await expect(attempt).rejects.toThrow("connection must be an object");
  expect(await f.site.vault.find({ workspaceId, id: "key-1" })).toEqual(before);
});

it("an update refuses a writer with no vault even if its read view found the credential", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, input);
  const before = await f.site.vault.find({ workspaceId, id: "key-1" });
  const repo = new Proxy(f.repo, { get(target, key) {
    if (key === "vault") return undefined;
    if (key === "findById") return target.findById.bind(target);
    return Reflect.get(target, key);
  } });
  await expect(updatePublishCredential({ ...f.deps, repo }, { workspaceId, id: "key-1", label: "Renamed" })).rejects.toMatchObject({ constructor: VaultError, code: "invalid-record" });
  expect(await f.site.vault.find({ workspaceId, id: "key-1" })).toEqual(before);
});

it("an update refuses a credential removed between DTO lookup and vault lookup", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, input);
  const find = f.repo.findById.bind(f.repo);
  vi.spyOn(f.repo, "findById").mockImplementationOnce(async required => {
    const record = await find(required);
    await f.site.vault.delete({ ...required, expectedRevision: 1 });
    return record;
  });
  const attempt = updatePublishCredential(f.deps, { workspaceId, id: "key-1", label: "Renamed" });
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialNotFoundError);
  await expect(attempt).rejects.toThrow("no publish credential 'key-1' in this workspace");
  expect(await f.site.vault.find({ workspaceId, id: "key-1" })).toBeNull();
});

it("an update reports a row lost before post-save description without recreating it", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, input);
  const put = f.site.vault.put.bind(f.site.vault);
  vi.spyOn(f.site.vault, "put").mockImplementationOnce(async required => {
    const row = await put(required);
    await f.site.vault.delete({ workspaceId, id: row.id, expectedRevision: row.revision });
    return row;
  });
  const attempt = updatePublishCredential(f.deps, { workspaceId, id: "key-1", label: "Renamed" });
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialNotFoundError);
  await expect(attempt).rejects.toThrow("saved publish credential 'key-1' could not be found");
  expect(await f.site.vault.find({ workspaceId, id: "key-1" })).toBeNull();
});

it.each(["missing record", "missing payload"] as const)("decrypt refuses a %s with safe storage copy", async mode => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, input);
  const record = await f.repo.findById({ workspaceId, id: "key-1" });
  if (!record) throw new Error("fixture credential missing");
  if (mode === "missing record") await f.site.vault.delete({ workspaceId, id: record.id, expectedRevision: 1 });
  else {
    const row = await f.site.vault.find({ workspaceId, id: record.id });
    if (!row) throw new Error("fixture credential missing");
    await f.site.vault.put({ record: { ...row, sealed: null, revision: row.revision + 1 }, expectedRevision: row.revision });
  }
  const attempt = decryptRecord({ deps: f.deps, record, providerId: "docs" });
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialSecretStoreUnconfiguredError);
  await expect(attempt).rejects.toThrow("The site credential store could not unlock the connection.");
});

it.each(["unchanged row", "deleted row"] as const)("a write conflict on an %s remains a CAS conflict rather than a duplicate", async mode => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, input);
  const before = await f.site.vault.find({ workspaceId, id: "key-1" });
  const conflict = new VaultError({ code: "conflict" });
  interceptVault({ deps: f.deps, configure: service => {
    vi.spyOn(service, "put").mockImplementation(async () => {
      if (mode === "deleted row") await f.site.vault.delete({ workspaceId, id: "key-1", expectedRevision: 1 });
      throw conflict;
    });
  } });
  await expect(updatePublishCredential(f.deps, { workspaceId, id: "key-1" })).rejects.toBe(conflict);
  expect(await f.site.vault.find({ workspaceId, id: "key-1" })).toEqual(mode === "deleted row" ? null : before);
});
