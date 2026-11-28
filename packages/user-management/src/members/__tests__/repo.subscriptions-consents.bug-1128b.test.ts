import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SqlMemberConsentRepo, SqlMemberSubscriptionRepo } from "../repo.js";
import { MemberConflictError, type MemberConsentRecord, type MemberSubscriptionRecord } from "../types.js";
import type { TestSqliteKernel } from "../../server/sql/__tests__/support/sqlite-kernel.js";
import { MEMBER_TABLES, membersDb } from "./members-sqlite.js";

/**
 * @file Lost updates in the subscription and consent SQL adapters. `setSubscriptionStatus`
 * (`member-admin-writes.ts`) and `confirmConsent`/`revokeConsent` (`consent-service.ts`) read the row
 * without a lock and save `version: existing.version + 1`, the same exact-prior-version shape
 * `SqlMemberRepo.save` compares on (C058). These two adapters write it blindly, so a second writer
 * built from the same read lands on top of the first with the same version and nobody is told.
 */
let db: TestSqliteKernel;
beforeEach(async () => { db = await membersDb(); });
afterEach(async () => { await db.close(); });

const subscription = (over: Partial<MemberSubscriptionRecord> = {}): MemberSubscriptionRecord => ({
  id: "s1", workspaceId: "w1", memberId: "m1", tierId: "t1", status: "active", source: "manual",
  startedAt: "t0", createdAt: "t0", updatedAt: "t0", version: 1, ...over,
});
const consent = (over: Partial<MemberConsentRecord> = {}): MemberConsentRecord => ({
  id: "c1", workspaceId: "w1", memberId: "m1", purpose: "newsletter", status: "granted", evidence: { source: "form" },
  grantedAt: "t0", createdAt: "t0", updatedAt: "t0", version: 1, ...over,
} as MemberConsentRecord);

describe("member subscription / consent saves from a stale read", () => {
  it("BUG Q-JB03-1: a second status write from the same read silently overwrites the first", async () => {
    const repo = new SqlMemberSubscriptionRepo({ kernel: db.kernel, tables: MEMBER_TABLES });
    await repo.save(subscription());
    // Two operators open the same subscription (both see version 1) ...
    const a = await repo.findById({ workspaceId: "w1", id: "s1" });
    const b = await repo.findById({ workspaceId: "w1", id: "s1" });
    if (!a || !b) throw new Error("seed row missing");
    // ... each saves `existing.version + 1`, exactly as `setSubscriptionStatus` does.
    await repo.save({ ...a, status: "canceled", canceledAt: "t1", externalRef: "r1", updatedAt: "t1", version: a.version + 1 });
    await expect(repo.save({ ...b, status: "expired", updatedAt: "t2", version: b.version + 1 }))
      .rejects.toBeInstanceOf(MemberConflictError);
    expect(await repo.findById({ workspaceId: "w1", id: "s1" })).toMatchObject({ status: "canceled", externalRef: "r1", version: 2 });
  });

  it("BUG Q-JB03-2: a stale consent write re-grants consent the member just revoked", async () => {
    const repo = new SqlMemberConsentRepo({ kernel: db.kernel, tables: MEMBER_TABLES });
    await repo.save(consent({ status: "pending", grantedAt: undefined }));
    const confirmRead = await repo.findByMemberAndPurpose({ workspaceId: "w1", memberId: "m1", purpose: "newsletter" });
    const revokeRead = await repo.findByMemberAndPurpose({ workspaceId: "w1", memberId: "m1", purpose: "newsletter" });
    if (!confirmRead || !revokeRead) throw new Error("seed row missing");
    await repo.save({ ...revokeRead, status: "revoked", revokedAt: "t1", updatedAt: "t1", version: revokeRead.version + 1 });
    await expect(repo.save({ ...confirmRead, status: "granted", grantedAt: "t2", updatedAt: "t2", version: confirmRead.version + 1 }))
      .rejects.toBeInstanceOf(MemberConflictError);
    expect(await repo.findByMemberAndPurpose({ workspaceId: "w1", memberId: "m1", purpose: "newsletter" }))
      .toMatchObject({ status: "revoked", version: 2 });
  });
});
