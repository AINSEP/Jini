import { describe, expect, it } from "vitest";
import { checkConsent, confirmConsent, requestConsent, revokeConsent, type ConsentServiceDeps } from "../consent-service.js";
import { InMemoryMemberConsentRepo } from "../repo.memory.js";
import { MemberNotFoundError, type MemberConsentRecord } from "../types.js";
import { memberAuthHarness, memberRow, T0, WS } from "./member-auth.gap-harness.js";

const input = { workspaceId: WS, memberId: "m-1", purpose: "newsletter" };
const evidence = { source: "signup", consentTextRef: "copy-v2", ip: "192.0.2.1" };
const confirmedEvidence = { source: "email-link", confirmTokenId: "token-7" };
const later = "2026-01-02T00:00:00.000Z";

function fixture({ hasMember = true }: { hasMember?: boolean }) {
  const h = memberAuthHarness({ members: hasMember ? [memberRow()] : [] });
  const consents = new InMemoryMemberConsentRepo();
  const deps: ConsentServiceDeps = { clock: h.deps.clock, ids: h.deps.ids, members: h.members, consents };
  return { deps, consents, setNow: h.setNow };
}

function row({ status = "pending" }: { status?: MemberConsentRecord["status"] }): MemberConsentRecord {
  return { ...input, id: "consent-old", status, evidence, version: 4, createdAt: T0, updatedAt: T0,
    grantedAt: T0, revokedAt: T0 };
}

const request = { ...input, evidence, originModule: "newsletter" };
const confirm = { ...input, evidence: confirmedEvidence, originModule: "confirmation" };

describe("consent lifecycle", () => {
  it("requests pending consent with evidence and an attributed initial revision", async () => {
    const f = fixture({});
    expect(await checkConsent({ deps: f.deps, input })).toEqual({ status: "none" });
    const expected = { ...input, id: "id-1", status: "pending", evidence, version: 1, createdAt: T0, updatedAt: T0 };
    expect(await requestConsent({ deps: f.deps, input: request })).toEqual({ consent: expected });
    expect(await f.consents.findByMemberAndPurpose(input)).toEqual(expected);
    expect(await checkConsent({ deps: f.deps, input })).toEqual({ status: "pending" });
    expect(await f.consents.listRevisions(input)).toEqual([{ ...input, consentId: "id-1", seq: 1,
      op: "consent_request", beforeJson: null, afterJson: { status: "pending" }, originModule: "newsletter", createdAt: T0 }]);
  });

  it.each(["pending", "granted", "revoked"] as const)("a new request resets %s consent without changing its identity", async status => {
    const f = fixture({});
    await f.consents.save(row({ status }));
    f.setNow(later);
    const freshEvidence = { source: "renewal", consentTextHash: "hash-v3" };
    const expected = { ...row({ status }), status: "pending", evidence: freshEvidence,
      grantedAt: undefined, revokedAt: undefined, updatedAt: later, version: 5 };
    expect(await requestConsent({ deps: f.deps, input: { ...request, evidence: freshEvidence } })).toEqual({ consent: expected });
    expect(await f.consents.findByMemberAndPurpose(input)).toEqual(expected);
    expect(await f.consents.listRevisions(input)).toEqual([{ ...input, consentId: "consent-old", seq: 1,
      op: "consent_request", beforeJson: { status }, afterJson: { status: "pending" }, originModule: "newsletter", createdAt: later }]);
  });

  it("confirms only pending consent and records the new evidence and grant timestamp", async () => {
    const f = fixture({});
    await requestConsent({ deps: f.deps, input: request });
    f.setNow(later);
    const expected = { ...input, id: "id-1", status: "granted", evidence: confirmedEvidence,
      version: 2, createdAt: T0, updatedAt: later, grantedAt: later };
    expect(await confirmConsent({ deps: f.deps, input: confirm })).toEqual({ consent: expected });
    expect(await f.consents.findByMemberAndPurpose(input)).toEqual(expected);
    expect(await checkConsent({ deps: f.deps, input })).toEqual({ status: "granted" });
    expect((await f.consents.listRevisions(input))[1]).toEqual({ ...input, consentId: "id-1", seq: 2,
      op: "consent_confirm", beforeJson: { status: "pending" }, afterJson: { status: "granted" }, originModule: "confirmation", createdAt: later });
  });

  it.each(["none", "granted", "revoked"] as const)("refuses confirmation of %s consent without adding a revision", async status => {
    const f = fixture({});
    const existing = status === "none" ? null : row({ status });
    if (existing) await f.consents.save(existing);
    await expect(confirmConsent({ deps: f.deps, input: confirm })).rejects.toEqual(
      new MemberNotFoundError("no pending consent request found for member 'm-1' / purpose 'newsletter'"));
    expect(await f.consents.findByMemberAndPurpose(input)).toEqual(existing);
    expect(await f.consents.listRevisions(input)).toEqual([]);
  });

  it.each([requestConsent, confirmConsent])("refuses a write for a missing member before creating consent", async write => {
    const f = fixture({ hasMember: false });
    await expect(write({ deps: f.deps, input: request })).rejects.toEqual(new MemberNotFoundError("member 'm-1' was not found"));
    expect(await f.consents.findByMemberAndPurpose(input)).toBeNull();
    expect(await f.consents.listRevisions(input)).toEqual([]);
  });

  it.each(["pending", "granted"] as const)("revokes %s consent once and preserves the first revocation on retry", async status => {
    const f = fixture({});
    const existing = row({ status });
    await f.consents.save(existing);
    f.setNow(later);
    const expected = { ...existing, status: "revoked", revokedAt: later, updatedAt: later, version: 5 };
    expect(await revokeConsent({ deps: f.deps, input })).toEqual({ consent: expected });
    f.setNow("2026-01-03T00:00:00.000Z");
    expect(await revokeConsent({ deps: f.deps, input })).toEqual({ consent: expected });
    expect(await f.consents.findByMemberAndPurpose(input)).toEqual(expected);
    expect(await checkConsent({ deps: f.deps, input })).toEqual({ status: "revoked" });
    expect(await f.consents.listRevisions(input)).toEqual([{ ...input, consentId: "consent-old", seq: 1,
      op: "consent_revoke", beforeJson: { status }, afterJson: { status: "revoked" }, originModule: "members", createdAt: later }]);
  });

  it("refuses revocation without a record and reads unknown members as none", async () => {
    const f = fixture({ hasMember: false });
    await expect(revokeConsent({ deps: f.deps, input })).rejects.toEqual(
      new MemberNotFoundError("no consent record found for member 'm-1' / purpose 'newsletter'"));
    expect(await checkConsent({ deps: f.deps, input })).toEqual({ status: "none" });
    expect(await f.consents.listRevisions(input)).toEqual([]);
  });

  it.each([{ workspaceId: "other" }, { memberId: "other" }, { purpose: "analytics" }])("reads only the requested workspace, member and purpose: %j", async scope => {
    const f = fixture({});
    await requestConsent({ deps: f.deps, input: request });
    expect(await checkConsent({ deps: f.deps, input: { ...input, ...scope } })).toEqual({ status: "none" });
    expect(await checkConsent({ deps: f.deps, input })).toEqual({ status: "pending" });
  });
});


it.each([requestConsent, confirmConsent, revokeConsent])("does not write consent when its transaction cannot start", async write => {
  const f = fixture({});
  const existing = row({ status: "pending" });
  await f.consents.save(existing);
  const failure = new Error("consent transaction unavailable");
  f.consents.transaction = async () => { throw failure; };
  await expect(write({ deps: f.deps, input: request })).rejects.toBe(failure);
  expect(await f.consents.findByMemberAndPurpose(input)).toEqual(existing);
  expect(await f.consents.listRevisions(input)).toEqual([]);
});

it.each([requestConsent, confirmConsent, revokeConsent])("saves the consent and its revision inside the same transaction", async write => {
  const f = fixture({});
  await f.consents.save(row({ status: "pending" }));
  const save = f.consents.save.bind(f.consents);
  const append = f.consents.appendRevision.bind(f.consents);
  const events: string[] = [];
  let inTransaction = false;
  f.consents.transaction = async ({ fn }) => {
    inTransaction = true;
    events.push("begin");
    try { return await fn(); }
    finally { inTransaction = false; events.push("end"); }
  };
  f.consents.save = async record => {
    expect(inTransaction).toBe(true);
    events.push("save");
    await save(record);
  };
  f.consents.appendRevision = async revision => {
    expect(inTransaction).toBe(true);
    events.push("revision");
    return append(revision);
  };
  await write({ deps: f.deps, input: request });
  expect(events).toEqual(["begin", "save", "revision", "end"]);
  expect((await f.consents.findByMemberAndPurpose(input))?.version).toBe(5);
  expect(await f.consents.listRevisions(input)).toHaveLength(1);
});
