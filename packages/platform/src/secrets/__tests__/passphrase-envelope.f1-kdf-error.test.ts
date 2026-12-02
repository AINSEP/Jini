import { expect, it, vi } from "vitest";

// F1 fix wave (coverage: passphrase-envelope.ts:140 — the scrypt error callback). A KDF failure
// (e.g. the memory ceiling) must reject with that error, never resolve a keyring from no key.
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, scrypt: (_p: unknown, _s: unknown, _len: unknown, _opts: unknown, cb: (error: Error | null, key?: Buffer) => void) => cb(new RangeError("scrypt: memory limit exceeded")) };
});

it("a scrypt failure rejects opening with the KDF error itself", async () => {
  const { openWithPassphrase } = await import("../passphrase-envelope.js");
  const envelope = JSON.stringify({
    header: { format: "jini-passphrase-envelope", version: 1,
      kdf: { name: "scrypt", salt: "ab".repeat(16), N: 32768, r: 8, p: 1 } },
    sealed: { alg: "aes-256-gcm", keyId: "v1", nonce: Buffer.alloc(12).toString("base64"), ciphertext: Buffer.alloc(16).toString("base64") },
  });
  await expect(openWithPassphrase({ envelope, passphrase: "x" })).rejects.toThrow(new RangeError("scrypt: memory limit exceeded"));
});

it("the historical fixture writer propagates a KDF failure instead of producing an unusable envelope", async () => {
  const { createPassphraseFixture } = await import("./fixtures/passphrase-envelope.js");
  const output = createPassphraseFixture({ payload: "secret fixture", passphrase: "fixture passphrase" }, {
    randomBytesFn: ({ byteLength }) => Buffer.alloc(byteLength, 0xab),
  });
  await expect(output).rejects.toThrow(RangeError);
  await expect(output).rejects.toThrow(new RangeError("scrypt: memory limit exceeded"));
});
