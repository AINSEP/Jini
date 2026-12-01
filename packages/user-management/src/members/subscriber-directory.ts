/**
 * @file `MembersSubscriberDirectory` — Members' implementation of Newsletter's
 * `SubscriberDirectoryPort` read seam (ADR-030 §4 entitlement axis; ADR-034 OPEN-1).
 *
 * Purpose:
 * Newsletter's `newsletter/ports.ts` declares `SubscriberDirectoryPort` as the
 * read-only seam it needs into Members to resolve a subscriber's address/deliverability
 * at audience-materialization time. This file is the one real implementation Members
 * owns for that seam — `subscriberId` IS `memberId` (ADR-030: "Publish
 * `AudienceDirectoryPort` (`getContacts→{memberId,email,emailDeliverable}`);
 * `subscriberId = memberId`").
 *
 * Deliverability is active + verified; purpose-specific consent is checked separately by
 * Newsletter's injected capability. This read seam does not assert consent or suppression.
 * `getContacts` performs one repository read per requested id with Promise.all. The send pipeline
 * supplies its materialized subscribed audience, so the read fan-out grows with that audience.
 */
import type { SubscriberContact, SubscriberDirectoryPort } from "../newsletter/ports.js";
import type { MemberRepoPort } from "./ports.js";
import type { MemberRecord } from "./types.js";

export interface MembersSubscriberDirectoryDeps {
  members: MemberRepoPort;
}

/**
 * Global email-deliverability rule (ADR-030 D1c, global half only): a member is
 * deliverable when their account is `active` AND their email has been verified.
 * The "no global suppression" clause is vacuously true until a suppression concept
 * exists on `MemberRecord`; purpose-specific consent remains a separate Newsletter check.
 *
 * @complexity O(1); pure function of the two `MemberRecord` fields it reads.
 * @overallScore 100
 */
function isEmailDeliverable(member: MemberRecord): boolean {
  return member.status === "active" && Boolean(member.emailVerifiedAt);
}

/**
 * Project a `MemberRecord` into the `SubscriberContact` shape Newsletter consumes.
 * `subscriberId` is the member's principal id; `subscriberId = memberId` (ADR-030).
 *
 * @complexity O(1).
 * @overallScore 100
 */
function toSubscriberContact(member: MemberRecord): SubscriberContact {
  return {
    subscriberId: member.id,
    workspaceId: member.workspaceId,
    email: member.email,
    emailDeliverable: isEmailDeliverable(member),
  };
}

/**
 * Members' implementation of `SubscriberDirectoryPort` (`../newsletter/ports.ts`).
 * Read-only: never writes subscriber identity/consent, only resolves contact info
 * for Newsletter's audience snapshot. See file header for the D1c global-only scope.
 *
 * @overallScore 100
 */
export class MembersSubscriberDirectory implements SubscriberDirectoryPort {
  private readonly deps: MembersSubscriberDirectoryDeps;
  constructor(deps: MembersSubscriberDirectoryDeps) {
    this.deps = deps;
  }

  /**
   * Resolve one subscriber's contact by id. `subscriberId` is looked up as a
   * `memberId` (ADR-030: `subscriberId = memberId`). Returns `null` when no member
   * exists for that id in the workspace — Newsletter is expected to treat a `null`
   * contact as undeliverable/skip, not as an error (no such member to suppress).
   *
   * @complexity O(1) — one `MemberRepoPort.findById` call.
   */
  async getContact(required: {
    workspaceId: string;
    subscriberId: string;
  }): Promise<SubscriberContact | null> {
    const member = await this.deps.members.findById({
      workspaceId: required.workspaceId,
      id: required.subscriberId,
    });
    return member ? toSubscriberContact(member) : null;
  }

  /**
   * Batch-resolve subscriber contacts. Unknown ids are silently omitted from the
   * result (the return shape is `readonly SubscriberContact[]`, not keyed by id) —
   * a Newsletter audience snapshot simply excludes rows for members that no longer
   * exist, rather than failing the whole batch over one stale id.
   *
   * @complexity O(k) sequential-await-free `findById` calls, k = `subscriberIds.length`.
   * Query fan-out is one read per requested id; the caller supplies the audience ids.
   */
  async getContacts(required: {
    workspaceId: string;
    subscriberIds: readonly string[];
  }): Promise<readonly SubscriberContact[]> {
    const contacts = await Promise.all(
      required.subscriberIds.map((subscriberId) =>
        this.getContact({ workspaceId: required.workspaceId, subscriberId })
      )
    );
    return contacts.filter((contact): contact is SubscriberContact => contact !== null);
  }
}
