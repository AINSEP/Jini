import { describe, expect, it } from "vitest";
import * as implementation from "../keyring.env.js";
import { inspectSiteKeyMaterial } from "../root-key/material.js";
import * as secrets from "../index.js";
import type { SiteKeyStatus, SiteKeyEnvironmentPort } from "../index.js";
import type { RootKeyHandle } from "@jini-ai/core/contracts/vault";

describe("canonical site key exports", () => {
  it("exports each canonical value as the same implementation as its implementation binding", () => {
    const names = ["Fixed", "Unusable", "", "parse", "fingerprint", "generateFile", "deriveFrom", "deriveSigningSecretFrom"];
    const suffixes = ["Keyring", "Error", "FileAlreadyExistsError", "Hex", "Hex", "", "", ""];
    for (const [index, prefix] of names.entries()) {
      const canonical = prefix + "SiteKey" + suffixes[index];
      const legacy = prefix + "Root" + "Key" + suffixes[index];
      expect((secrets as Record<string, unknown>)[canonical], canonical).toBeTypeOf("function");
      expect((secrets as Record<string, unknown>)[canonical]).toBe((implementation as unknown as Record<string, unknown>)[legacy]);
    }
    expect(secrets.parseSiteKeyHex({ raw: "aa".repeat(32) })).toMatchObject({ ok: true });
    expect(secrets.fingerprintSiteKeyHex({ hex: "aa".repeat(32) })).toBe("e0e77a507412");
  });

  it("exposes canonical port and status types through the public entry", () => {
    const handle: RootKeyHandle = { keyId: "v1" };
    const env: SiteKeyEnvironmentPort = { read: () => "aa".repeat(32) };
    const status: SiteKeyStatus = inspectSiteKeyMaterial({ sources: [{ kind: "env" }], env: () => ({}), siteKeyFilePathFrom: () => "/unused", readSiteKeySourceMaterial: () => ({ raw: env.read({ name: "KEY" })! }) });
    expect(handle.keyId).toBe("v1");
    expect(status.active).toBe(true);
  });
});
