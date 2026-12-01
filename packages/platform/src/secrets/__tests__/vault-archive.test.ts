import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { VaultError } from "@jini-ai/core/contracts/vault";
import { InMemoryKeyring } from "../keyring.memory.js";
import { AesGcmSecretSealer } from "../secret-sealer.aesgcm.js";
import { SecretsVaultService, InMemoryVaultRepo, createVaultMetaParsers, buildVaultAad } from "../credential-sets/index.js";
import { prepareVaultArchiveRestore } from "../credential-sets/vault-archive.js";

function fixture(workspaceId: string) {
  const repo = new InMemoryVaultRepo({});
  const keyring = new InMemoryKeyring({ hkdfSalt: "archive-test" }, { keyId: workspaceId });
  const sealer = new AesGcmSecretSealer({ keyring });
  const vault = new SecretsVaultService({ repo, keyring, sealer, metaParsers: createVaultMetaParsers({}), authorize: async () => {},
    now: () => "2026-10-31T00:00:00Z", newId: () => "unused" });
  const scope = { workspaceId, kind: "vendor" as const, ownerKey: "host", principalId: null, binding: null };
  const put = { ...scope, id: "key", expectedRevision: null, provider: "provider", label: "Main", meta: { credentialType: "vendor", worksFor: ["provider"] }, payload: { token: "private-provider-token" } };
  return { repo, keyring, sealer, vault, scope, put };
}

const archiveEntry = { id: "key", kind: "vendor" as const, ownerKey: "host", binding: null, provider: "provider",
  label: "Main", isDefault: true, meta: { credentialType: "vendor", worksFor: ["provider"] }, payload: { token: "private-provider-token" } };

test("archive uses logical payloads and prepares fresh recipient envelopes without publishing partial writes", async () => {
  const source = fixture("source"), target = fixture("recipient");
  await source.vault.put(source.put);
  const before = (await source.repo.find({ workspaceId: "source", id: "key" }))!;
  const records = await prepareVaultArchiveRestore({ vault: target.vault, workspaceId: "recipient", entries: [archiveEntry] });
  assert.equal(await target.repo.find({ workspaceId: "recipient", id: "key" }), null);
  await target.repo.applyBatch!({ ops: records.map(record => ({ put: { record, expectedRevision: null } })) });
  assert.deepEqual((await target.vault.get({ ...target.scope, id: "key" }))?.payload, source.put.payload);
  assert.notEqual(records[0]!.sealed!.ciphertext, before.sealed!.ciphertext);
  await assert.rejects(source.sealer.open({ sealed: records[0]!.sealed! }, { aad: buildVaultAad(records[0]!) }));
}, 10000);

test("invalid later entry and duplicate identity reject before any recipient write", async () => {
  const source = fixture("source"), target = fixture("recipient");
  await source.vault.put(source.put);
  const entries = [archiveEntry];
  await assert.rejects(prepareVaultArchiveRestore({ vault: target.vault, workspaceId: "recipient", entries: [...entries, { ...entries[0]!, id: "other", meta: { unregistered: true } }] }));
  await assert.rejects(prepareVaultArchiveRestore({ vault: target.vault, workspaceId: "recipient", entries: [...entries, ...entries] }));
  assert.deepEqual(await target.repo.list(target.scope), []);
}, 10000);

test("archive rejects an over-limit restore without preparing even the first entry", async () => {
  const target = fixture("recipient");
  const entry = { id: "key", kind: "personal-execution" as const, ownerKey: "host", binding: null, provider: "provider", label: "Key",
    isDefault: false, meta: {}, payload: null };
  const entries = Array.from({ length: 2001 }, (_, index) => ({ ...entry, id: `key-${index}` }));
  await assert.rejects(prepareVaultArchiveRestore({ vault: target.vault, workspaceId: "recipient", entries }), { code: "invalid-record" });
  assert.deepEqual(await target.repo.list(target.scope), []);
});

test.each(["personal-execution", "mcp-env", "mcp-auth"] as const)("archive refuses %s before preparing recipient secrets", async kind => {
  const target = fixture("recipient");
  const prepare = vi.spyOn(target.vault, "prepare");
  try {
    await assert.rejects(prepareVaultArchiveRestore({
      vault: target.vault, workspaceId: "recipient", entries: [{ ...archiveEntry, kind }],
    }), error => {
      assert(error instanceof VaultError);
      assert.equal(error.code, "context");
      assert.equal(error.message, new VaultError({ code: "context" }).message);
      return true;
    });
    assert.deepEqual(prepare.mock.calls, []);
    assert.deepEqual(await target.repo.list(target.scope), []);
  } finally {
    prepare.mockRestore();
  }
});
