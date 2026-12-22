import { describe, expect, it } from "vitest";
import { memberCreateRoute, type MemberCreateFn } from "../create.js";
import { classifyMemberError, FakeMemberConflictError, fakeMember, fakeMemberDto, PRINCIPAL, recordingAuthorize, refusalOf, signal, WORKSPACE_ID } from "./helpers.js";

const deps = (createMember: MemberCreateFn) => ({ workspaceId: WORKSPACE_ID, createMember, classifyMemberError });
const input = { body: { email: "new@example.test", name: "New Person" } };

describe("memberCreateRoute", () => {
  it("authorizes member.manage, creates in this workspace and answers a taken email with 409", async () => {
    const asked: unknown[] = [];
    const createMember: MemberCreateFn = async (required) => { asked.push(required); return { member: fakeMember() }; };
    const { authorize, calls } = recordingAuthorize();
    const result = await memberCreateRoute.handle({ input, deps: deps(createMember), context: PRINCIPAL, authorize }, { signal });
    expect(calls).toEqual([{ permission: "member.manage", entityType: "member" }]);
    expect(asked).toEqual([{ workspaceId: WORKSPACE_ID, email: "new@example.test", name: "New Person" }]);
    expect(result).toEqual({ ok: true, value: { member: fakeMemberDto() } });

    const taken: MemberCreateFn = async () => { throw new FakeMemberConflictError("member with email 'new@example.test' already exists"); };
    expect(await refusalOf(() => memberCreateRoute.handle({ input, deps: deps(taken), context: PRINCIPAL, authorize }))).toEqual({
      status: 409, body: { error: "member with email 'new@example.test' already exists" },
    });
  });
});
