import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import { toAdminMemberResponse, type AdminMemberEnvelope, type AdminMemberResponse } from "../../http/members.js";
import { authorizeMemberManage, rejectMemberError, type MemberErrorClassifier, type MemberErrorStatuses, type MemberRoutePrincipal } from "./shared.js";

/**
 * Creates one pending member (`createMember` in the members library, without owner provisioning):
 * no mail is sent and no session is minted.
 */
export type MemberCreateFn = (required: { workspaceId: string; email: string; name: string | undefined }) => Promise<{ member: AdminMemberResponse }>;

/** The deps this route reads. */
export interface MemberCreateRouteDeps {
  workspaceId: string;
  createMember: MemberCreateFn;
  classifyMemberError: MemberErrorClassifier;
}

/** A conflict here is a taken or trashed email, whose own message tells the operator which. */
const MEMBER_CREATE_ERRORS: MemberErrorStatuses = { validation: 400, conflict: 409 };

/** The raw body, coerced only after authorization so a denied caller always gets the 403. */
interface MemberCreateInput { body: Record<string, unknown> }

/** POST create a pending member by email, with an optional display name. */
export const memberCreateRoute = defineJsonRoute<MemberCreateInput, AdminMemberEnvelope, MemberCreateRouteDeps, MemberRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/members",
  parse: (raw) => ok({ value: { body: (raw.body ?? {}) as Record<string, unknown> } }),
  handle: async ({ input, deps, authorize }, { reporter } = {}) => {
    await authorizeMemberManage({ authorize });
    const email = String(input.body.email ?? "");
    const name = input.body.name === undefined || input.body.name === null ? undefined : String(input.body.name);
    try {
      const result = await deps.createMember({ workspaceId: deps.workspaceId, email, name });
      return ok({ value: { member: toAdminMemberResponse(result.member) } });
    } catch (err) {
      return rejectMemberError({ err, classify: deps.classifyMemberError, statuses: MEMBER_CREATE_ERRORS }, { reporter });
    }
  },
}, { successStatus: 201 });
