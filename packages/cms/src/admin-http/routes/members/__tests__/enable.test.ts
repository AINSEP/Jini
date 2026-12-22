import { describe, expect, it } from "vitest";
import { memberEnableRoute, type MemberEnableFn } from "../enable.js";
import { classifyMemberError, fakeMember, fakeMemberDto, PRINCIPAL, recordingAuthorize, signal, WORKSPACE_ID } from "./helpers.js";

const deps = (enableMember: MemberEnableFn) => ({ workspaceId: WORKSPACE_ID, enableMember, classifyMemberError, versionConflictMessage: "host reload copy" });
const input = { memberId: "member-1" };

describe("memberEnableRoute", () => {
  it("authorizes member.manage for the member, then enables it in this workspace", async () => {
    const asked: unknown[] = [];
    const enableMember: MemberEnableFn = async (required) => { asked.push(required); return { member: fakeMember({ status: "active" }) }; };
    const { authorize, calls } = recordingAuthorize();
    const result = await memberEnableRoute.handle({ input, deps: deps(enableMember), context: PRINCIPAL, authorize }, { signal });
    expect(calls).toEqual([{ permission: "member.manage", entityType: "member", entityId: "member-1" }]);
    expect(asked).toEqual([{ workspaceId: WORKSPACE_ID, memberId: "member-1" }]);
    expect(result).toEqual({ ok: true, value: { member: fakeMemberDto({ status: "active" }) } });

    const denied = recordingAuthorize(["member.manage"]);
    await expect(memberEnableRoute.handle({ input, deps: deps(enableMember), context: PRINCIPAL, authorize: denied.authorize })).rejects.toThrow("denied member.manage");
    expect(asked).toHaveLength(1);
  });
});
