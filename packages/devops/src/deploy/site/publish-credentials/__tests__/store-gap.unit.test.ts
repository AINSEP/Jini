import { expect, it, vi } from "vitest";
import { VaultError } from "@jini-ai/core/contracts/vault";
import { credentialTarget, storeFixture } from "./store-fixture.js";
import {
  bound, createPublishCredential, decryptRecord, describeCredential, inventory,
  invalidatePublishCredentialCompatibility, listPublishCredentials, publishHostsForCredential,
  PublishCredentialDuplicateLabelError, PublishCredentialSecretStoreUnconfiguredError,
  scopeOfRow, updatePublishCredential,
} from "../store.js";
import { PublishCredentialValidationError } from "../store-validation.js";
import { hasDefaultForPublish, resolveDefaultForPublish, resolveForPublish } from "../store-resolution.js";

it("module eligibility narrows compatibility and rejects malformed grant metadata", () => {
  const original = credentialTarget("docs", "vendor");
  const acceptsCredential = vi.fn(({ worksFor }: { worksFor: readonly string[] }) => worksFor.includes("domain-write"));
  const target = { ...original, module: { ...original.module, acceptsCredential } };
  const { deps, registry } = storeFixture([target, credentialTarget("archive", "vendor")]);
  const hosts = (worksFor: string | (string | number)[]) => publishHostsForCredential({ deps, registry,
    credential: { kind: "vendor", provider: "vendor", label: "Team", meta: { credentialType: "vendor", worksFor } } });
  expect(hosts(["vendor"])).toEqual(["archive"]);
  expect(hosts(["vendor", "domain-write"])).toEqual(["docs", "archive"]);
  expect(hosts("vendor")).toEqual([]);
  expect(hosts(["vendor", 42])).toEqual([]);
  expect(acceptsCredential.mock.calls).toEqual([[{ worksFor: ["vendor"] }], [{ worksFor: ["vendor", "domain-write"] }]]);
});

it("compatibility changes invalidate only hosts whose eligibility changed, including additions and removal", () => {
  const { deps, registry } = storeFixture([credentialTarget("docs", "vendor"), credentialTarget("archive", "archive-vendor"), credentialTarget("both", "vendor")]);
  const cache = { delete: vi.fn() };
  const common = { deps, registry, cache, workspaceId: "site" };
  invalidatePublishCredentialCompatibility({ ...common, before: { credentialType: "vendor", worksFor: ["docs", "both"] }, after: { credentialType: "vendor", worksFor: ["archive", "both"] } });
  expect(cache.delete.mock.calls).toEqual([[{ workspaceId: "site", target: "docs" }], [{ workspaceId: "site", target: "archive" }]]);
  cache.delete.mockClear();
  invalidatePublishCredentialCompatibility({ ...common, after: { credentialType: "vendor", worksFor: ["both"] } });
  invalidatePublishCredentialCompatibility({ ...common, before: { credentialType: "vendor", worksFor: ["both"] } });
  expect(cache.delete.mock.calls).toEqual([[{ workspaceId: "site", target: "both" }], [{ workspaceId: "site", target: "both" }]]);
});

it("a module refusing a saved grant cannot supply either a default or an explicit key", async () => {
  const original = credentialTarget("docs", "vendor");
  const target = { ...original, module: { ...original.module, acceptsCredential: ({ worksFor }: { worksFor: readonly string[] }) => worksFor.includes("domain-write") } };
  const { deps, site } = storeFixture([target]);
  const saved = await createPublishCredential(deps, { workspaceId: "site", label: "Read only", connection: { providerId: "docs", token: "read-token" } });
  expect(await listPublishCredentials(deps, { workspaceId: "site" })).toMatchObject([{ id: saved.id, providerId: "docs", publishHosts: [], defaultFor: [], isDefault: false }]);
  expect(await hasDefaultForPublish(deps, { workspaceId: "site", providerId: "docs", id: saved.id })).toBeNull();
  expect(await resolveForPublish(deps, { workspaceId: "site", id: saved.id })).toBeNull();
  expect(site.sealer.open).not.toHaveBeenCalled();
});

it("storage scope fallback is explicit and missing vault bindings fail closed", () => {
  const { deps } = storeFixture([]);
  expect(scopeOfRow(deps, { workspaceId: "site", row: { workspaceId: "old-scope" } })).toMatchObject({ workspaceId: "site", scope: "site", deps });
  expect(() => scopeOfRow({ ...deps, credentialScopes: () => [] }, { workspaceId: "site", row: { workspaceId: "site" } }))
    .toThrow("Publish credential has no storage scope");
  expect(() => bound({ repo: {} })).toThrow(VaultError);
  expect(() => bound({ repo: {} })).toThrow("Secrets vault: invalid-record");
});

it("a project save cannot be hidden by a same-label site key", async () => {
  const { deps, site, project } = storeFixture([credentialTarget("docs", "vendor")], { withProject: true });
  await createPublishCredential(deps, { workspaceId: "site", label: "Team", scope: "site", connection: { providerId: "docs", token: "site-token" } });
  const save = createPublishCredential(deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "project-token" } });
  await expect(save).rejects.toThrow(PublishCredentialDuplicateLabelError);
  await expect(save).rejects.toThrow("a 'docs' credential labeled 'Team' already exists in this workspace");
  expect(await project.vault.list({ workspaceId: "project", ownerKey: "assistant", kind: "vendor", principalId: null })).toEqual([]);
  expect((await site.vault.find({ workspaceId: "site", id: "key-1" }))?.label).toBe("Team");
});

it.each(["rename", "provider"] as const)("a same-revision %s collision keeps the feature's duplicate-label error", async change => {
  const { deps, site } = storeFixture([credentialTarget("docs", "vendor"), credentialTarget("archive", "archive-vendor")]);
  await createPublishCredential(deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "original-token" } });
  const before = await site.vault.find({ workspaceId: "site", id: "key-1" });
  const put = vi.spyOn(site.vault, "put").mockRejectedValue(new VaultError({ code: "conflict" }));
  try {
    const request = updatePublishCredential(deps, { workspaceId: "site", id: "key-1", ...(change === "rename" ? { label: "Occupied" } : { connection: { providerId: "archive" } }) });
    await expect(request).rejects.toThrow(PublishCredentialDuplicateLabelError);
    await expect(request).rejects.toThrow("a '" + (change === "rename" ? "docs" : "archive") + "' credential labeled '" + (change === "rename" ? "Occupied" : "Team") + "' already exists in this workspace");
    expect(await site.vault.find({ workspaceId: "site", id: "key-1" })).toEqual(before);
  } finally { put.mockRestore(); }
});

it.each(["unchanged", "stale", "deleted"] as const)("a %s row preserves a CAS conflict instead of reporting duplicate label", async state => {
  const { deps, site } = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "original-token" } });
  const id = { workspaceId: "site", id: "key-1" };
  const conflict = new VaultError({ code: "conflict" });
  const put = vi.spyOn(site.vault, "put").mockImplementation(async () => {
    if (state === "stale") await site.vault.patchMeta({ ...id, expectedRevision: 1, patch: { accountLabel: "new" }, updatedAt: "2026-11-01T00:00:00Z" });
    if (state === "deleted") await site.vault.delete({ ...id, expectedRevision: 1 });
    throw conflict;
  });
  try {
    await expect(updatePublishCredential(deps, { ...id, ...(state === "unchanged" ? { isDefault: true } : { label: "New name" }) })).rejects.toBe(conflict);
    expect(await site.vault.find(id)).toEqual(state === "deleted" ? null : expect.objectContaining({ label: "Team", revision: state === "stale" ? 2 : 1 }));
  } finally { put.mockRestore(); }
});

it.each(["ordinary", "vault"] as const)("a %s storage failure is preserved without relabelling it as a duplicate", async kind => {
  const { deps, site } = storeFixture([credentialTarget("docs", "vendor")]);
  const failure = kind === "ordinary" ? new Error("disk unavailable") : new VaultError({ code: "invalid-record" });
  const put = vi.spyOn(site.vault, "put").mockRejectedValue(failure);
  try {
    await expect(createPublishCredential(deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "fixture-token" } })).rejects.toBe(failure);
    expect(await describeCredential(deps, { workspaceId: "site", id: "key-1" })).toBeNull();
  } finally { put.mockRestore(); }
});

it("invalid scope is rejected before any secret is sealed", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "vendor")]);
  const request = createPublishCredential(deps, { workspaceId: "site", scope: "elsewhere", label: "Team", connection: { providerId: "docs", token: "fixture-token" } });
  await expect(request).rejects.toThrow(PublishCredentialValidationError);
  await expect(request).rejects.toThrow('scope must be "site" or "project"');
  expect(site.sealer.seal).not.toHaveBeenCalled();
  expect(await inventory({ deps, workspaceId: "site" })).toEqual([]);
});

it("replacement validates non-object connections and leaves the old sealed value intact", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "original-token" } });
  const before = await site.vault.find({ workspaceId: "site", id: "key-1" });
  await expect(updatePublishCredential(deps, { workspaceId: "site", id: "key-1", connection: null })).rejects.toThrow("connection must be an object");
  expect(await site.vault.find({ workspaceId: "site", id: "key-1" })).toEqual(before);
});

it("a vanished selected key cannot be resolved or used as the default", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "original-token" } });
  const list = site.vault.list.bind(site.vault);
  const spy = vi.spyOn(site.vault, "list").mockImplementationOnce(async query => {
    const rows = await list(query);
    await site.vault.delete({ workspaceId: "site", id: "key-1", expectedRevision: 1 });
    return rows;
  });
  try { expect(await resolveDefaultForPublish(deps, { workspaceId: "site", providerId: "docs" })).toBeNull(); }
  finally { spy.mockRestore(); }
  expect(await hasDefaultForPublish(deps, { workspaceId: "site", providerId: "missing" })).toBeNull();
});

it("decryptRecord refuses missing envelopes and maps open failures to the safe store error", async () => {
  const { deps, repo, site } = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "original-token" } });
  const record = await repo.findById({ workspaceId: "site", id: "key-1" });
  if (!record) throw new Error("missing fixture key");
  expect(await decryptRecord({ deps, record, providerId: "docs" })).toEqual({ providerId: "docs", token: "original-token" });
  site.sealer.open.mockRejectedValueOnce("private diagnostic");
  const failure = decryptRecord({ deps, record, providerId: "docs" });
  await expect(failure).rejects.toThrow(PublishCredentialSecretStoreUnconfiguredError);
  await expect(failure).rejects.toThrow(deps.storageMessage);
  await site.vault.delete({ workspaceId: "site", id: "key-1", expectedRevision: 1 });
  await expect(decryptRecord({ deps, record, providerId: "docs" })).rejects.toThrow(deps.storageMessage);
});

it.each(["key", "scope"] as const)("a damaged envelope %s is refused through the real vault and deterministic sealer", async damage => {
  const { deps, site } = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "fixture-token-1234" } });
  const row = await site.vault.find({ workspaceId: "site", id: "key-1" });
  if (!row?.sealed) throw new Error("missing fixture envelope");
  await site.vault.put({ expectedRevision: row.revision, record: { ...row, revision: row.revision + 1,
    sealed: { ...row.sealed, ...(damage === "key" ? { keyId: "foreign-key" } : { nonce: "foreign-scope" }) } } });
  const request = resolveForPublish(deps, { workspaceId: "site", id: "key-1", providerId: "docs" });
  await expect(request).rejects.toThrow(PublishCredentialSecretStoreUnconfiguredError);
  await expect(request).rejects.toThrow(deps.storageMessage);
  expect(site.sealer.open).toHaveBeenCalledTimes(1);
});

it.each([undefined, null, 42, "", "   "].map(token => ({ token })))
("a legacy custom payload with token $token cannot become a usable provider connection", async ({ token }) => {
  const { buildVaultAad } = await import("@jini-ai/platform/secrets/credential-sets");
  const { deps, repo, site } = storeFixture([credentialTarget("docs", "vendor", [{ name: "accessKey", label: "Key", required: true }], "accessKey")]);
  const identity = { ...repo.credentialVault.scope({ workspaceId: "site", kind: "custom" }), id: "legacy" };
  const sealed = await site.sealer.seal({ key: { keyId: "site-key" }, aad: buildVaultAad(identity), plaintext: JSON.stringify({ token }) });
  await site.vault.put({ expectedRevision: null, record: { ...identity, provider: null, label: "Legacy", revision: 1, sealed,
    meta: { credentialType: "custom", worksFor: ["docs"], category: "api" }, last4: null, tokenLength: null,
    createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" } });
  const request = resolveForPublish(deps, { workspaceId: "site", id: "legacy", providerId: "docs" });
  await expect(request).rejects.toThrow(PublishCredentialSecretStoreUnconfiguredError);
  await expect(request).rejects.toThrow(deps.storageMessage);
});

it("a selected credential losing its payload during inventory is refused as an unlock failure", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "fixture-token" } });
  const row = await site.vault.find({ workspaceId: "site", id: "key-1" });
  if (!row) throw new Error("missing fixture row");
  const list = site.vault.list.bind(site.vault);
  const spy = vi.spyOn(site.vault, "list").mockImplementationOnce(async query => {
    const snapshot = await list(query);
    await site.vault.put({ expectedRevision: row.revision, record: { ...row, revision: row.revision + 1, sealed: null } });
    return snapshot;
  });
  try {
    const request = resolveForPublish(deps, { workspaceId: "site", id: "key-1", providerId: "docs" });
    await expect(request).rejects.toThrow(PublishCredentialSecretStoreUnconfiguredError);
    await expect(request).rejects.toThrow(deps.storageMessage);
    expect(site.sealer.open).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});

it("a target withdrawing its credential spec while a key opens cannot return a connection", async () => {
  const target = credentialTarget("docs", "vendor");
  const f = storeFixture([target]);
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "fixture-token" } });
  const { credential: _spec, ...withoutSpec } = target.descriptor;
  let withdrawn = false;
  const registry = { ...f.registry, get: (id: string) => id !== "docs" ? undefined : withdrawn ? { ...target, descriptor: withoutSpec } : target };
  const open = f.site.sealer.open.getMockImplementation();
  if (!open) throw new Error("missing sealer implementation");
  f.site.sealer.open.mockImplementationOnce(async (input, options) => { withdrawn = true; return open(input, options); });
  expect(await resolveForPublish({ ...f.deps, loadDeployTargets: async () => registry }, { workspaceId: "site", id: "key-1", providerId: "docs" })).toBeNull();
});

it("an overbroad injected vault inventory cannot widen workspace, owner or binding", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "fixture-token" } });
  const [good] = await inventory({ deps: f.deps, workspaceId: "site" });
  if (!good) throw new Error("missing inventory fixture");
  const rows = [good, { ...good, workspaceId: "elsewhere" }, { ...good, kind: "source-control" as const },
    { ...good, ownerKey: "other-owner" }, { ...good, principalId: "other-person" }, { ...good, binding: "other-binding" }, { ...good, configured: false }];
  const binding = f.repo.credentialVault;
  const realOpen = binding.open.bind(binding);
  const queries: unknown[] = [];
  const spy = vi.spyOn(binding, "open").mockImplementation(required => {
    const service = realOpen(required);
    service.list = async input => { queries.push(input); return input.kind === "vendor" ? rows : []; };
    return service;
  });
  try {
    expect(await inventory({ deps: f.deps, workspaceId: "site" })).toEqual([good]);
    expect(queries).toEqual([binding.scope({ workspaceId: "site", kind: "vendor" }), binding.scope({ workspaceId: "site", kind: "custom" })]);
  } finally { spy.mockRestore(); }
});

it("a row deleted after its ownership lookup is reported missing before replacement", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "fixture-token" } });
  const find = f.repo.findById.bind(f.repo);
  const spy = vi.spyOn(f.repo, "findById").mockImplementationOnce(async input => {
    const row = await find(input);
    await f.site.vault.delete({ ...input, expectedRevision: 1 });
    return row;
  });
  try {
    const request = updatePublishCredential(f.deps, { workspaceId: "site", id: "key-1", label: "New" });
    await expect(request).rejects.toThrow("no publish credential 'key-1' in this workspace");
    expect(await f.site.vault.find({ workspaceId: "site", id: "key-1" })).toBeNull();
  } finally { spy.mockRestore(); }
});

it("a saved key whose target disappears cannot be returned as a publishable summary", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "fixture-token" } });
  const load = vi.spyOn(f.deps, "loadDeployTargets").mockResolvedValueOnce(f.registry)
    .mockResolvedValueOnce({ get: () => undefined, list: () => [], refusals: [] });
  try {
    await expect(updatePublishCredential(f.deps, { workspaceId: "site", id: "key-1", label: "Renamed" }))
      .rejects.toThrow("saved publish credential 'key-1' could not be found");
    expect(await f.site.vault.find({ workspaceId: "site", id: "key-1" })).toMatchObject({ label: "Renamed", revision: 2 });
  } finally { load.mockRestore(); }
});

it("shared-key replacement uses the owner writer only with the submitted-card grant", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")], { withProject: true });
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Shared", connection: { providerId: "docs", token: "original-token" } });
  const project = f.repo.project;
  if (!project) throw new Error("missing project fixture");
  Object.defineProperty(project, "createRepo", { value: f.projectRepo });
  await expect(updatePublishCredential({ ...f.deps, allowSharedKeyReplacement: true }, { workspaceId: "site", id: "key-1", label: "Writer missing" })).rejects.toThrow("P25_OWNER_KEY_READ_ONLY");
  Object.defineProperty(project, "replaceRepo", { value: f.projectRepo });
  await expect(updatePublishCredential(f.deps, { workspaceId: "site", id: "key-1", label: "Unapproved" })).rejects.toThrow("P25_OWNER_KEY_READ_ONLY");
  expect(await f.project.vault.find({ workspaceId: "project", id: "key-1" })).toMatchObject({ label: "Shared", revision: 1 });
  expect(await updatePublishCredential({ ...f.deps, allowSharedKeyReplacement: true }, { workspaceId: "site", id: "key-1", label: "Approved" }))
    .toMatchObject({ label: "Approved", scope: "project" });
  expect(await f.project.vault.find({ workspaceId: "project", id: "key-1" })).toMatchObject({ label: "Approved", revision: 2 });
  expect(await f.site.vault.find({ workspaceId: "site", id: "key-1" })).toBeNull();
});

it("an owner create conflict retains its actionable duplicate-label copy", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  class ProjectConflict extends Error {}
  const failure = new ProjectConflict("Your project already has a key named 'Team'. Use it here, or pick another name.");
  const put = vi.spyOn(f.site.vault, "put").mockRejectedValue(failure);
  try {
    const request = createPublishCredential({ ...f.deps, ProjectKeyCreateConflictError: ProjectConflict },
      { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "fixture-token" } });
    await expect(request).rejects.toThrow(PublishCredentialDuplicateLabelError);
    await expect(request).rejects.toThrow(failure.message);
    expect(await inventory({ deps: f.deps, workspaceId: "site" })).toEqual([]);
  } finally { put.mockRestore(); }
});

it("an explicit connection replacement can change vendors without preserving the old token", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor"), credentialTarget("archive", "archive-vendor")]);
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "old-token-1234" } });
  expect(await updatePublishCredential(f.deps, { workspaceId: "site", id: "key-1", connection: { providerId: "archive", token: "new-token-9876" } }))
    .toMatchObject({ vendorId: "archive-vendor", publishHosts: ["archive"], worksFor: ["archive-vendor"], tokenTail: "9876" });
  expect(await resolveForPublish(f.deps, { workspaceId: "site", id: "key-1", providerId: "docs" })).toBeNull();
  expect((await resolveForPublish(f.deps, { workspaceId: "site", id: "key-1", providerId: "archive" }))?.connection)
    .toEqual({ providerId: "archive", token: "new-token-9876" });
});

it.each([true, false])("legacy custom inventory derives the host vendor only when compatible (%s)", async compatible => {
  const { buildVaultAad } = await import("@jini-ai/platform/secrets/credential-sets");
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  const identity = { ...f.repo.credentialVault.scope({ workspaceId: "site", kind: "custom" }), id: "custom-key" };
  const sealed = await f.site.sealer.seal({ key: { keyId: "site-key" }, aad: buildVaultAad(identity), plaintext: JSON.stringify({ token: "short" }) });
  await f.site.vault.put({ expectedRevision: null, record: { ...identity, provider: null, label: "Legacy", revision: 1, sealed,
    meta: { credentialType: "custom", worksFor: compatible ? ["docs"] : [], category: "api" }, last4: null, tokenLength: null,
    createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" } });
  expect(await listPublishCredentials(f.deps, { workspaceId: "site" })).toEqual(compatible ? [{
    id: "custom-key", label: "Legacy", providerId: "docs", vendorId: "vendor", configured: true, credentialType: "custom", worksFor: ["docs"],
    publishHosts: ["docs"], defaultFor: ["docs"], isDefault: true, tokenTail: "", tokenHint: null, accountLabel: null,
    createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z",
  }] : []);
  expect(f.site.sealer.open).not.toHaveBeenCalled();
});

it("a metadata repository without a replacement vault fails closed before changing its row", async () => {
  const f = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Team", connection: { providerId: "docs", token: "fixture-token" } });
  // A metadata-only adapter may locate a key but cannot perform a credential replacement.
  const repo = Object.create(f.repo) as typeof f.repo;
  Object.defineProperty(repo, "vault", { value: undefined });
  Object.defineProperty(repo, "findById", { value: f.repo.findById.bind(f.repo) });
  const request = updatePublishCredential({ ...f.deps, repo }, { workspaceId: "site", id: "key-1", label: "Rejected" });
  await expect(request).rejects.toThrow(VaultError);
  await expect(request).rejects.toThrow("Secrets vault: invalid-record");
  expect(await f.site.vault.find({ workspaceId: "site", id: "key-1" })).toMatchObject({ label: "Team", revision: 1 });
});
