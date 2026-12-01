/** @file Pins the `api-connection` vault kind: it is a valid scope kind, its default metadata
 * parser accepts no fields (hosts register the owning feature's parser). */
import assert from "node:assert/strict";
import { test } from "vitest";
import { AesGcmSecretSealer } from "../secret-sealer.aesgcm.js";
import { InMemoryKeyring } from "../keyring.memory.js";
import { InMemoryVaultRepo, SecretsVaultService, createVaultMetaParsers } from "../credential-sets/index.js";
import { VAULT_KINDS, type VaultContext, type VaultMeta } from "@jini-ai/core/contracts/vault";

const token = "connection-token-12345678";

function site(workspaceId: string, parsers = createVaultMetaParsers({})) {
  const repo = new InMemoryVaultRepo({});
  const keyring = new InMemoryKeyring({ hkdfSalt: "api-connection-kind-tests" }, { keyId: workspaceId });
  const sealer = new AesGcmSecretSealer({ keyring });
  const service = new SecretsVaultService({ repo, keyring, sealer, authorize: async () => {}, metaParsers: parsers,
    now: () => "2026-10-20T00:00:00Z", newId: () => "generated" });
  const context: VaultContext = { workspaceId, kind: "api-connection", ownerKey: "plugin-a", principalId: null, binding: null };
  return { repo, sealer, service, context };
}

test("api-connection is a vault kind with a parser", () => {
  assert.equal(VAULT_KINDS.includes("api-connection"), true);
  assert.equal(typeof createVaultMetaParsers({})["api-connection"], "function");
});

test("the default api-connection parser accepts empty metadata and refuses any field", () => {
  const parse = createVaultMetaParsers({})["api-connection"];
  assert.deepEqual(parse({ meta: {} }), {});
  assert.throws(() => parse({ meta: { status: "active" } }), { code: "invalid-meta" });
});

test("a host-registered api-connection parser owns the metadata shape", async () => {
  // The vault checks the metadata is a plain JSON object before any registered parser sees it.
  const parser = (input: { meta: unknown }): VaultMeta => ({ ...(input.meta as VaultMeta), checked: true });
  const { service, context } = site("ws", createVaultMetaParsers({}, { parsers: { "api-connection": parser } }));
  const saved = await service.put({ ...context, id: "row-1", expectedRevision: null, provider: null, label: "row-1",
    meta: { status: "active" }, payload: { token } });
  assert.deepEqual(saved.meta, { status: "active", checked: true });
});
