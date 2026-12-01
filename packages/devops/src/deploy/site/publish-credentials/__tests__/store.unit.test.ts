import { expect, it, vi } from "vitest";
import { buildVaultAad } from "@jini-ai/platform/secrets/credential-sets";
import { createPublishCredential, deletePublishCredential, describeCredential, healAccountLabel, listPublishCredentials, PublishCredentialDuplicateLabelError, PublishCredentialNotFoundError, PublishCredentialSecretStoreUnconfiguredError, updatePublishCredential } from "../store.js";
import { findPublishCredentialRecord, hasDefaultForPublish, resolveDefaultForPublish, resolveForPublish } from "../store-resolution.js";
import { credentialTarget, storeFixture } from "./store-fixture.js";
import { VaultError } from "@jini-ai/core/contracts/vault";
import { bound, invalidatePublishCredentialCompatibility, publishHostsForCredential } from "../store.js";
import { PublishCredentialValidationError } from "../store-validation.js";

const workspaceId = "site";
const build = (label: string, token: string, providerId = "docs") => ({ workspaceId, label, connection: { providerId, token } });

it("compatibility invalidation deletes only hosts whose eligibility changed, including removal and creation", () => {
  const { deps, registry } = storeFixture([credentialTarget("docs", "vendor"), credentialTarget("archive", "vendor"), credentialTarget("other", "other")]);
  const cache = { delete: vi.fn() };
  invalidatePublishCredentialCompatibility({ deps, registry, cache, workspaceId,
    before: { credentialType: "vendor", worksFor: ["docs", "other"] }, after: { credentialType: "vendor", worksFor: ["archive", "other"] } });
  expect(cache.delete.mock.calls).toEqual([[{ workspaceId, target: "docs" }], [{ workspaceId, target: "archive" }]]);
  cache.delete.mockClear();
  invalidatePublishCredentialCompatibility({ deps, registry, cache, workspaceId, before: { credentialType: "vendor", worksFor: ["docs"] } });
  invalidatePublishCredentialCompatibility({ deps, registry, cache, workspaceId, after: { credentialType: "vendor", worksFor: ["archive"] } });
  expect(cache.delete.mock.calls).toEqual([[{ workspaceId, target: "docs" }], [{ workspaceId, target: "archive" }]]);
});

it.each([undefined, "docs", ["docs", 12]])("a host's compatibility predicate refuses malformed worksFor %j before calling the plugin", worksFor => {
  const acceptsCredential = vi.fn(() => true);
  const host = credentialTarget("docs", "vendor");
  const { deps, registry } = storeFixture([{ ...host, module: { ...host.module, acceptsCredential } }]);
  expect(publishHostsForCredential({ deps, registry, credential: { kind: "vendor", provider: "vendor", label: "Key", meta: { credentialType: "vendor", ...(worksFor === undefined ? {} : { worksFor }) } } })).toEqual([]);
  expect(acceptsCredential).not.toHaveBeenCalled();
});

it("a valid compatibility list is still subject to the hosting module's narrowing predicate", () => {
  const acceptsCredential = vi.fn(() => false);
  const host = credentialTarget("docs", "vendor");
  const { deps, registry } = storeFixture([{ ...host, module: { ...host.module, acceptsCredential } }]);
  expect(publishHostsForCredential({ deps, registry, credential: { kind: "vendor", provider: "vendor", label: "Key", meta: { credentialType: "vendor", worksFor: ["vendor"] } } })).toEqual([]);
  expect(acceptsCredential).toHaveBeenCalledExactlyOnceWith({ worksFor: ["vendor"] });
});

it("an invalid creation scope is refused before a secret is sealed", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "vendor")]);
  const attempt = createPublishCredential(deps, { ...build("Team", "private-token"), scope: "global" });
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialValidationError);
  await expect(attempt).rejects.toThrow("scope");
  expect(site.sealer.seal).not.toHaveBeenCalled();
  expect(await listPublishCredentials(deps, { workspaceId })).toEqual([]);
});

it("a project create refuses a label already used on this site without writing to the project store", async () => {
  const { deps, project } = storeFixture([credentialTarget("docs", "vendor")], { withProject: true });
  await createPublishCredential(deps, { ...build("Team", "local-token"), scope: "site" });
  const attempt = createPublishCredential(deps, build("Team", "project-token"));
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialDuplicateLabelError);
  await expect(attempt).rejects.toThrow("a 'docs' credential labeled 'Team' already exists in this workspace");
  expect(project.sealer.seal).not.toHaveBeenCalled();
  expect((await listPublishCredentials(deps, { workspaceId })).map(row => [row.label, row.scope])).toEqual([["Team", "site"]]);
});

it("renaming into an existing label reports a duplicate without overwriting either connection", async () => {
  const { deps } = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(deps, build("First", "first-token"));
  await createPublishCredential(deps, build("Second", "second-token"));
  const attempt = updatePublishCredential(deps, { workspaceId, id: "key-2", label: "First" });
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialDuplicateLabelError);
  await expect(attempt).rejects.toThrow("a 'docs' credential labeled 'First' already exists in this workspace");
  expect((await resolveForPublish(deps, { workspaceId, id: "key-1" }))?.connection.token).toBe("first-token");
  expect(await resolveForPublish(deps, { workspaceId, id: "key-2" })).toMatchObject({ label: "Second", connection: { token: "second-token" } });
});

it("a stale revision conflict is preserved instead of being misreported as a duplicate label", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "vendor")]);
  await createPublishCredential(deps, build("Team", "original-token"));
  const saved = await site.vault.find({ workspaceId, id: "key-1" });
  if (!saved) throw new Error("credential fixture did not save");
  const conflict = new VaultError({ code: "conflict" });
  const put = vi.spyOn(site.vault, "put").mockImplementationOnce(async ({ record }) => {
    await site.vault.patchMeta({ workspaceId, id: record.id, expectedRevision: saved.revision, patch: { accountLabel: "concurrent" }, updatedAt: "2026-11-01T00:00:00Z" });
    throw conflict;
  });
  try {
    await expect(updatePublishCredential(deps, { workspaceId, id: "key-1", label: "Renamed" })).rejects.toBe(conflict);
    expect(await describeCredential(deps, { workspaceId, id: "key-1" })).toMatchObject({ label: "Team", accountLabel: "concurrent" });
  } finally { put.mockRestore(); }
});

it("an owner-authorized shared-key replacement writes to the project replacement port", async () => {
  const { deps, repo, projectRepo, project, site } = storeFixture([credentialTarget("docs", "vendor")], { withProject: true });
  const saved = await createPublishCredential(deps, build("Shared", "original-token"));
  // The replacement writer shares storage with the read view but has its own observable binding.
  const replacementOpen = vi.fn(projectRepo.credentialVault.open);
  const replacement = new Proxy(projectRepo, { get(target, key, receiver) {
    return key === "credentialVault" ? { ...target.credentialVault, open: replacementOpen } : Reflect.get(target, key, receiver);
  } });
  Object.assign(repo, { project: { workspaceId: "project", repo: projectRepo, createRepo: projectRepo, replaceRepo: replacement,
    sealer: project.sealer, keyring: project.keyring } });
  expect(await updatePublishCredential({ ...deps, allowSharedKeyReplacement: true }, { workspaceId, id: saved.id, label: "Shared renamed" }))
    .toMatchObject({ id: saved.id, label: "Shared renamed", scope: "project" });
  expect(await project.vault.find({ workspaceId: "project", id: saved.id })).toMatchObject({ label: "Shared renamed" });
  expect(await site.vault.find({ workspaceId, id: saved.id })).toBeNull();
  expect(replacementOpen).toHaveBeenCalledExactlyOnceWith({ ...deps, allowSharedKeyReplacement: true, repo: replacement,
    sealer: project.sealer, keyring: project.keyring, storageError: expect.any(Function) });
  expect((await resolveForPublish(deps, { workspaceId, id: saved.id }))?.connection.token).toBe("original-token");
});

it("a repo with no host vault binding refuses instead of silently serving an empty inventory", async () => {
  await expect(Promise.resolve().then(() => bound({ repo: {} }))).rejects.toMatchObject({ constructor: VaultError, code: "invalid-record" });
});

it("an incompatible vendor key stays editable while rows for uninstalled vendors are omitted", async () => {
  const docs = credentialTarget("docs", "docs-vendor");
  const archive = credentialTarget("archive", "archive-vendor");
  const { deps, site } = storeFixture([docs, archive]);
  await createPublishCredential(deps, { ...build("Unassigned", "saved-token"), worksFor: [] });
  await createPublishCredential(deps, build("Archive", "archive-token", "archive"));
  const { credential: _credential, ...descriptor } = archive.descriptor;
  const bare = { ...archive, descriptor };
  const listed = await listPublishCredentials({ ...deps, loadDeployTargets: async () => ({
    list: () => [docs, bare], get: id => id === "docs" ? docs : id === "archive" ? bare : undefined, refusals: [],
  }) }, { workspaceId });
  expect(listed.map(({ providerId, vendorId, label, publishHosts, defaultFor, isDefault }) => ({ providerId, vendorId, label, publishHosts, defaultFor, isDefault })))
    .toEqual([{ providerId: "docs", vendorId: "docs-vendor", label: "Unassigned", publishHosts: [], defaultFor: [], isDefault: false }]);
  expect(site.sealer.open).not.toHaveBeenCalled();
  expect(await site.vault.find({ workspaceId, id: "key-2" })).toMatchObject({ label: "Archive", provider: "archive-vendor" });
});

it("creates and promotes named keys without disclosing or re-sealing secrets on metadata updates", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "docs-vendor")]);
  const first = await createPublishCredential(deps, build("Team key", "fake-one-2345"));
  const other = await createPublishCredential(deps, { ...build("Release key", "fake-two-9876"), isDefault: false });
  expect(first).toMatchObject({ id: "key-1", isDefault: true, tokenTail: "2345", publishHosts: ["docs"], defaultFor: ["docs"] });
  expect(other).toMatchObject({ id: "key-2", isDefault: false, defaultFor: [] });
  expect(JSON.stringify(await listPublishCredentials(deps, { workspaceId }))).not.toContain("fake-one");
  const before = await site.vault.find({ workspaceId, id: "key-2" });
  await updatePublishCredential(deps, { workspaceId, id: "key-2", label: "Release renamed", isDefault: true });
  expect(site.sealer.seal).toHaveBeenCalledTimes(2);
  expect(site.sealer.open).not.toHaveBeenCalled();
  const updated = await site.vault.find({ workspaceId, id: "key-2" });
  expect(updated).toMatchObject({ label: "Release renamed", isDefault: true, sealed: before?.sealed });
  expect((await describeCredential(deps, { workspaceId, id: "key-1" }))?.isDefault).toBe(false);
  expect(await hasDefaultForPublish(deps, { workspaceId, providerId: "docs" })).toEqual({ id: "key-2", revision: updated?.revision });
  expect(await resolveDefaultForPublish(deps, { workspaceId, providerId: "docs" })).toEqual({
    id: "key-2", revision: updated?.revision, label: "Release renamed", connection: { providerId: "docs", token: "fake-two-9876" },
  });
  expect(await resolveForPublish(deps, { workspaceId, id: "key-1" })).toMatchObject({
    providerId: "docs", vendorId: "docs-vendor", isDefault: false, connection: { providerId: "docs", token: "fake-one-2345" },
  });
});

it("rejects competing labels without mutating the existing key and never opens incompatible ids", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "docs-vendor"), credentialTarget("archive", "archive-vendor")]);
  await createPublishCredential(deps, build("Team", "docs-token-2345"));
  const duplicate = createPublishCredential(deps, build("Team", "different-token"));
  await expect(duplicate).rejects.toThrow(PublishCredentialDuplicateLabelError);
  await expect(duplicate).rejects.toThrow("a 'docs' credential labeled 'Team' already exists in this workspace");
  expect((await listPublishCredentials(deps, { workspaceId })).map(row => row.id)).toEqual(["key-1"]);
  expect(await hasDefaultForPublish(deps, { workspaceId, providerId: "archive", id: "key-1" })).toBeNull();
  expect(await resolveForPublish(deps, { workspaceId, id: "key-1", providerId: "archive" })).toBeNull();
  expect(await resolveForPublish(deps, { workspaceId, id: "not-saved" })).toBeNull();
  expect(await resolveDefaultForPublish(deps, { workspaceId, providerId: "missing" })).toBeNull();
  expect(await resolveDefaultForPublish(deps, { workspaceId, providerId: "archive" })).toBeNull();
  expect(site.sealer.open).not.toHaveBeenCalled();
  await expect(updatePublishCredential(deps, { workspaceId, id: "missing", label: "new" })).rejects.toThrow(PublishCredentialNotFoundError);
  expect(await resolveForPublish(deps, { workspaceId, id: "key-1", providerId: "docs" })).toMatchObject({ connection: { token: "docs-token-2345" } });
});

it("heals, resolves and deletes the row in its owning store without shadowing a local key", async () => {
  const { deps, site, project } = storeFixture([credentialTarget("docs", "docs-vendor")], { withProject: true });
  const shared = await createPublishCredential(deps, build("Shared", "project-token-2345"));
  const local = await createPublishCredential(deps, { ...build("Local", "site-token-9876"), scope: "site" });
  expect(shared.scope).toBe("project");
  expect(local.scope).toBe("site");
  const sharedId = { workspaceId, id: "key-1" };
  expect((await findPublishCredentialRecord(deps, sharedId))?.workspaceId).toBe("project");
  expect((await findPublishCredentialRecord(deps, { workspaceId, id: "key-2" }))?.workspaceId).toBe("site");
  await healAccountLabel(deps, { ...sharedId, accountLabel: "team-account", expectedBasis: { id: sharedId.id, revision: 1 } });
  expect(await project.vault.find({ workspaceId: "project", id: "key-1" })).toMatchObject({ meta: { accountLabel: "team-account" } });
  expect(await site.vault.find(sharedId)).toBeNull();
  expect((await resolveDefaultForPublish(deps, { workspaceId, providerId: "docs" }))?.id).toBe("key-2");
  expect((await resolveForPublish(deps, sharedId))?.connection).toEqual({ providerId: "docs", token: "project-token-2345" });
  expect(project.sealer.open).toHaveBeenCalledTimes(1);
  await deletePublishCredential(deps, sharedId);
  expect(await findPublishCredentialRecord(deps, sharedId)).toBeNull();
  expect((await listPublishCredentials(deps, { workspaceId })).map(row => row.id)).toEqual(["key-2"]);
});

it("a provider-only move retains the envelope, retargets compatibility and clears the old account", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "docs-vendor"), credentialTarget("archive", "archive-vendor")]);
  await createPublishCredential(deps, { ...build("Team", "docs-token-2345"), worksFor: ["docs", "docs-vendor", "other"] });
  await healAccountLabel(deps, { workspaceId, id: "key-1", accountLabel: "old-account", expectedBasis: { id: "key-1", revision: 1 } });
  const before = await site.vault.find({ workspaceId, id: "key-1" });
  expect(await updatePublishCredential(deps, { workspaceId, id: "key-1", connection: { providerId: "archive", token: "" } }))
    .toMatchObject({ providerId: "archive", vendorId: "archive-vendor", worksFor: ["archive-vendor", "other"], accountLabel: null });
  expect(await site.vault.find({ workspaceId, id: "key-1" })).toMatchObject({ provider: "archive-vendor", sealed: before?.sealed });
  expect(site.sealer.seal).toHaveBeenCalledTimes(1);
  expect(site.sealer.open).not.toHaveBeenCalled();
  expect(await resolveForPublish(deps, { workspaceId, id: "key-1", providerId: "docs" })).toBeNull();
  expect((await resolveDefaultForPublish(deps, { workspaceId, providerId: "archive" }))?.connection)
    .toEqual({ providerId: "archive", token: "docs-token-2345" });
});

it("replacement can clear an optional secret while retaining the required token", async () => {
  const host = credentialTarget("docs", "docs-vendor", [
    { name: "token", label: "Token", required: true },
    { name: "session", label: "Session", required: false, secret: true },
    { name: "region", label: "Region", required: true },
  ]);
  const { deps } = storeFixture([host]);
  await createPublishCredential(deps, { workspaceId, label: "Regional", connection: { providerId: "docs", token: "original-token", session: "session-value", region: "west" } });
  await updatePublishCredential(deps, { workspaceId, id: "key-1", connection: { providerId: "docs", token: "", session: null, region: "east" } });
  expect((await resolveDefaultForPublish(deps, { workspaceId, providerId: "docs" }))?.connection)
    .toEqual({ providerId: "docs", token: "original-token", region: "east" });
});

it("maps a credential open fault to a safe store error without falling back to another key", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "docs-vendor")]);
  await createPublishCredential(deps, build("Team", "docs-token-2345"));
  site.sealer.open.mockRejectedValueOnce(new Error("raw keyring diagnostic"));
  const request = resolveDefaultForPublish(deps, { workspaceId, providerId: "docs" });
  await expect(request).rejects.toThrow(PublishCredentialSecretStoreUnconfiguredError);
  await expect(request).rejects.toThrow("The site credential store could not unlock the connection.");
  expect(site.sealer.open).toHaveBeenCalledTimes(1);
});

it("opens a compatible custom key through its legacy kind and projects only the target token", async () => {
  const host = credentialTarget("docs", "docs-vendor", [{ name: "accessKey", label: "Key", required: true }], "accessKey");
  const { deps, repo, site } = storeFixture([host]);
  // A legacy row predates the vault service's prohibition on creating new custom-kind rows.
  const identity = { ...repo.credentialVault.scope({ workspaceId, kind: "custom" }), id: "legacy-key" };
  const sealed = await site.sealer.seal({ key: { keyId: "site-key" }, aad: buildVaultAad(identity),
    plaintext: JSON.stringify({ token: "legacy-token-1234", privateField: "never forward this" }) });
  const summary = await site.vault.put({ expectedRevision: null, record: { ...identity, provider: null, label: "Legacy",
    meta: { credentialType: "custom", worksFor: ["docs"], category: "api" }, sealed, last4: null, tokenLength: null,
    revision: 1, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z" } });
  expect(await hasDefaultForPublish(deps, { workspaceId, providerId: "docs", id: "legacy-key" }))
    .toEqual({ id: "legacy-key", revision: summary.revision });
  expect(await resolveForPublish(deps, { workspaceId, id: "legacy-key" })).toEqual({
    providerId: "docs", vendorId: "docs-vendor", label: "Legacy", revision: summary.revision,
    isDefault: true, connection: { providerId: "docs", accessKey: "legacy-token-1234" },
  });
  site.sealer.open.mockResolvedValueOnce(JSON.stringify({ privateField: "not a token" }));
  const unusable = resolveForPublish(deps, { workspaceId, id: "legacy-key" });
  await expect(unusable).rejects.toBeInstanceOf(PublishCredentialSecretStoreUnconfiguredError);
  await expect(unusable).rejects.toThrow("The site credential store could not unlock the connection.");
});

it("site keys hide matching project labels without hiding other shared keys", async () => {
  const { deps } = storeFixture([credentialTarget("docs", "docs-vendor")], { withProject: true });
  await createPublishCredential(deps, build("Team", "hidden-project-key"));
  await createPublishCredential(deps, build("Other workspace key", "eligible-project-key"));
  await createPublishCredential(deps, { ...build("Team", "visible-site-key"), scope: "site" });
  expect((await listPublishCredentials(deps, { workspaceId })).map(({ id, scope, isDefault }) => [id, scope, isDefault])).toEqual([
    ["key-3", "site", true], ["key-2", "project", false],
  ]);
  expect(await resolveForPublish(deps, { workspaceId, id: "key-1" })).toBeNull();
  expect((await resolveForPublish(deps, { workspaceId, id: "key-2" }))?.connection.token).toBe("eligible-project-key");
  expect((await resolveDefaultForPublish(deps, { workspaceId, providerId: "docs" }))?.id).toBe("key-3");
});

it("a key made incompatible after inventory cannot publish using the stale metadata", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "docs-vendor")]);
  const saved = await createPublishCredential(deps, build("Team", "docs-token-2345"));
  const id = { workspaceId, id: saved.id };
  const stored = await site.vault.find(id);
  if (!stored) throw new Error("credential fixture did not save");
  const readList = site.vault.list.bind(site.vault);
  const list = vi.spyOn(site.vault, "list").mockImplementationOnce(async query => {
    const snapshot = await readList(query);
    await site.vault.patchMeta({ ...id, expectedRevision: stored.revision, patch: { worksFor: [] }, updatedAt: "2026-11-01T00:00:00Z" });
    return snapshot;
  });
  try {
    expect(await resolveForPublish(deps, { ...id, providerId: "docs" })).toBeNull();
    expect(await site.vault.find(id)).toMatchObject({ meta: { worksFor: [] }, revision: stored.revision + 1 });
  } finally {
    list.mockRestore();
  }
});

it.each([null, { vendorId: "docs-vendor" }, { vendorId: "docs-vendor", token: 19 }, { vendorId: "docs-vendor", token: "   " }])("a readable but unusable stored payload %j produces the safe storage refusal", async payload => {
  const { deps, site } = storeFixture([credentialTarget("docs", "docs-vendor")]);
  await createPublishCredential(deps, build("Team", "saved-token"));
  site.sealer.open.mockResolvedValueOnce(JSON.stringify(payload));
  const attempt = resolveForPublish(deps, { workspaceId, id: "key-1", providerId: "docs" });
  await expect(attempt).rejects.toBeInstanceOf(PublishCredentialSecretStoreUnconfiguredError);
  await expect(attempt).rejects.toThrow("The site credential store could not unlock the connection.");
  expect(await describeCredential(deps, { workspaceId, id: "key-1" })).toMatchObject({ id: "key-1", label: "Team" });
});

it("default resolution refuses a selected row deleted after inventory without opening a different key", async () => {
  const { deps, site } = storeFixture([credentialTarget("docs", "docs-vendor")]);
  await createPublishCredential(deps, build("Team", "saved-token"));
  const list = site.vault.list.bind(site.vault);
  const spy = vi.spyOn(site.vault, "list").mockImplementationOnce(async input => {
    const snapshot = await list(input);
    await site.vault.delete({ workspaceId, id: "key-1", expectedRevision: 1 });
    return snapshot;
  });
  try {
    expect(await resolveDefaultForPublish(deps, { workspaceId, providerId: "docs" })).toBeNull();
    expect(await site.vault.find({ workspaceId, id: "key-1" })).toBeNull();
    expect(site.sealer.open).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});

it('refuses a compatible credential whose envelope is cleared after inventory without calling the sealer', async () => {
  const { deps, site } = storeFixture([credentialTarget('docs', 'docs-vendor')]);
  const saved = await createPublishCredential(deps, build('Cleared', 'original-token'));
  const identity = { workspaceId, id: saved.id };
  const stored = await site.vault.find(identity);
  if (!stored) throw new Error('credential fixture did not save');
  const list = site.vault.list.bind(site.vault);
  const spy = vi.spyOn(site.vault, 'list').mockImplementationOnce(async query => {
    const snapshot = await list(query);
    await site.vault.put({ expectedRevision: stored.revision, record: { ...stored, sealed: null, revision: stored.revision + 1 } });
    return snapshot;
  });
  const opensBefore = site.sealer.open.mock.calls.length;
  try {
    const attempt = resolveForPublish(deps, { ...identity, providerId: 'docs' });
    await expect(attempt).rejects.toBeInstanceOf(PublishCredentialSecretStoreUnconfiguredError);
    await expect(attempt).rejects.toThrow('The site credential store could not unlock the connection.');
    expect(site.sealer.open.mock.calls).toHaveLength(opensBefore);
    expect(await site.vault.find(identity)).toMatchObject({ id: saved.id, label: 'Cleared', sealed: null, revision: stored.revision + 1 });
  } finally { spy.mockRestore(); }
});
