import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";

import { toAdminMemberResponse, type AdminMemberEnvelope, type AdminMemberResponse } from "../../http/members.js";
import { authorizeMemberManage, memberIdParam, rejectMemberError, type MemberErrorClassifier, type MemberErrorStatuses, type MemberRoutePrincipal } from "./shared.js";

/**
 * Re-enables one disabled member (`enableMember` in the members library). A member who is not
 * disabled is returned unchanged.
 */
export type MemberEnableFn = (required: { workspaceId: string; memberId: string }) => Promise<{ member: AdminMemberResponse }>;

/** The deps this route reads. */
export interface MemberEnableRouteDeps {
  workspaceId: string;
  enableMember: MemberEnableFn;
  classifyMemberError: MemberErrorClassifier;
  /** The host's product copy for an enable that lost the member compare-and-set, answered verbatim. */
  versionConflictMessage: string;
}

const MEMBER_ENABLE_ERRORS: MemberErrorStatuses = { "not-found": 404, validation: 400 };

/** POST re-enable a disabled member. Same permission and conflict handling as the disable route. */
export const memberEnableRoute = defineJsonRoute<{ memberId: string }, AdminMemberEnvelope, MemberEnableRouteDeps, MemberRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/members/:memberId/enable",
  parse: (raw) => ok({ value: { memberId: memberIdParam(raw.params) } }),
  handle: async ({ input, deps, authorize }, { reporter } = {}) => {
    await authorizeMemberManage({ authorize }, { entityId: input.memberId });
    try {
      const result = await deps.enableMember({ workspaceId: deps.workspaceId, memberId: input.memberId });
      return ok({ value: { member: toAdminMemberResponse(result.member) } });
    } catch (err) {
      if (deps.classifyMemberError({ err }) === "conflict") rejectRoute({ status: 409, code: "VERSION_CONFLICT", error: deps.versionConflictMessage });
      return rejectMemberError({ err, classify: deps.classifyMemberError, statuses: MEMBER_ENABLE_ERRORS }, { reporter });
    }
  },
});
