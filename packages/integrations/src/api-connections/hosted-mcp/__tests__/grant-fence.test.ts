import { describe, expect, it, vi } from "vitest";
import type { GrantKey, GrantRead } from "../../issuance.js";
import { createHostedGrantFence, type HostedGrantWriter } from "../oauth-row-writes.js";

const key: GrantKey = { owner: "owner", server: "server", incarnation: "first", grant: "grant" };
const revision = { editVersion: 4, grantRevision: 0 };
const envelope = { alg: "test", keyId: "key", nonce: "nonce", ciphertext: "old" };
const sealed = { kind: "sealed", revision, envelope, schema: 1, state: "usable" } as const;
const empty = { kind: "empty", revision } as const;
const replacement = { sealedOAuth: { ...envelope, ciphertext: "new" }, schema: 2 } as const;

function fixture(initial: Exclude<GrantRead, { kind: "unavailable" }>) {
  let stored = initial;
  const read = vi.fn(async () => stored);
  const compareAndWrite: HostedGrantWriter["compareAndWrite"] = async (askedKey, epoch, decide) => {
    expect(askedKey).toEqual(key);
    expect(epoch).toBe(3);
    const write = decide(stored);
    // A CAS miss must keep the original snapshot, including its revision.
    if (write === null) return false;
    stored = write;
    return true;
  };
  const writer: HostedGrantWriter = {
    read,
    compareAndWrite,
    exclusive(askedKey, work) {
      expect(askedKey).toEqual(key);
      return work(3);
    },
  };
  const log = vi.fn();
  return { fence: createHostedGrantFence(writer, log), read, log };
}

describe("hosted OAuth grant fence", () => {
  it.each([sealed, empty])("preserves the $kind read", async current => {
    const { fence, log } = fixture(current);
    expect(await fence.read(key)).toEqual(current);
    expect(log).not.toHaveBeenCalled();
  });

  it("logs corruption as a redacted typed code", async () => {
    const corrupt = { kind: "corrupt", revision } as const;
    const { fence, log } = fixture(corrupt);
    expect(await fence.read(key)).toEqual(corrupt);
    expect(log.mock.calls).toEqual([[{ code: "OAUTH_GRANT_CORRUPT" }]]);
  });

  it("preserves the grant on a storage outage", async () => {
    const { fence, read, log } = fixture(sealed);
    const cause = new Error("fixture-private-oauth-value");
    read.mockRejectedValueOnce(cause);
    const result = await fence.read(key);
    expect(result).toEqual({
      kind: "unavailable",
      cause: Object.assign(new Error("Hosted OAuth grant storage is unavailable."), { code: "OAUTH_GRANT_STORAGE_UNAVAILABLE" }),
      retryable: true,
    });
    expect(JSON.stringify(result)).not.toContain(cause.message);
    expect(await fence.read(key)).toEqual(sealed);
    expect(log).not.toHaveBeenCalled();
  });

  it.each([sealed, empty])("replaces a current $kind snapshot under the lease", async current => {
    const { fence } = fixture(current);
    expect(await fence.exclusive(key, epoch => fence.replace(key, epoch, current, replacement))).toBe(true);
    expect(await fence.read(key)).toEqual({ kind: "sealed", envelope: replacement.sealedOAuth,
      revision: { editVersion: 4, grantRevision: 1 }, schema: 2, state: "usable" });
  });

  it.each([
    { ...sealed, revision: { ...revision, editVersion: 3 } },
    { ...sealed, revision: { ...revision, grantRevision: 1 } },
    { ...sealed, schema: 2 as const },
    { ...sealed, state: "in-flight" as const },
    { ...sealed, envelope: { ...envelope, keyId: "other" } },
    { ...sealed, envelope: { ...envelope, alg: "other" } },
    { ...sealed, envelope: { ...envelope, nonce: "other" } },
    { ...sealed, envelope: { ...envelope, ciphertext: "other" } },
    empty,
  ])("rejects a stale snapshot %#", async prior => {
    const { fence } = fixture(sealed);
    expect(await fence.replace(key, 3, prior, replacement)).toBe(false);
    expect(await fence.read(key)).toEqual(sealed);
  });

  it("rejects a sealed snapshot after the grant is removed", async () => {
    const { fence } = fixture(empty);
    expect(await fence.replace(key, 3, sealed, replacement)).toBe(false);
    expect(await fence.read(key)).toEqual(empty);
  });
});

describe("grant writer transitions", () => {
  const v2 = { ...sealed, schema: 2 } as const;

  it("records rotation and clears it only on the matching token commit", async () => {
    const { fence } = fixture(v2);
    const current = { ...v2, revision: { ...revision, grantRevision: 1 }, state: "in-flight" } as const;
    expect(await fence.replace(key, 3, v2, { inFlight: true })).toBe(true);
    expect(await fence.read(key)).toEqual(current);
    expect(await fence.replace(key, 3, v2, replacement)).toBe(false);
    expect(await fence.replace(key, 3, current, { inFlight: true })).toBe(false);
    expect(await fence.read(key)).toEqual(current);
    expect(await fence.replace(key, 3, current, replacement)).toBe(true);
    expect(await fence.read(key)).toEqual({ ...v2, envelope: replacement.sealedOAuth,
      revision: { ...revision, grantRevision: 2 } });
  });

  it("blocks a legacy grant without changing its envelope or edit revision", async () => {
    const { fence } = fixture(sealed);
    expect(await fence.replace(key, 3, sealed, { inFlight: true })).toBe(false);
    expect(await fence.replace(key, 3, sealed, { blocked: true })).toBe(true);
    expect(await fence.read(key)).toEqual({ ...sealed, state: "blocked",
      revision: { ...revision, grantRevision: 1 } });
  });

  it("revokes using a revision that invalidates older empty snapshots", async () => {
    const { fence } = fixture(empty);
    expect(await fence.replace(key, 3, empty, { blocked: true })).toBe(false);
    expect(await fence.replace(key, 3, empty, { revoked: true })).toBe(true);
    expect(await fence.replace(key, 3, empty, replacement)).toBe(false);
    expect(await fence.read(key)).toEqual({ kind: "empty", revision: { ...revision, grantRevision: 1 } });
  });
});
