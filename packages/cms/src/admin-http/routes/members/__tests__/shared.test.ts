import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { describe, expect, it } from "vitest";
import { memberActorId, memberIdParam, rejectMemberError } from "../shared.js";
import { classifyMemberError, FakeMemberConflictError, refusalOf } from "./helpers.js";

describe("members route shared guards", () => {
  it("reads :memberId, falling back to an empty id when the host adapter filled none", () => {
    expect(memberIdParam({ memberId: "m1" })).toBe("m1");
    expect(memberIdParam({})).toBe("");
  });

  it("reads the actor id off the principal and fails closed without one", () => {
    expect(memberActorId({ context: { id: "p1" } })).toBe("p1");
    expect(() => memberActorId({ context: undefined })).toThrow(/no authenticated principal/);
  });

  it("refuses with the table's status for the classified kind and the error's own message", async () => {
    const err = new FakeMemberConflictError("clash");
    const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
    const refusal = await refusalOf(() => rejectMemberError({ err, classify: classifyMemberError, statuses: { conflict: 409 } }, { reporter }));
    expect(refusal).toEqual({ status: 409, body: { error: "clash" } });
    // A 4xx is the typed refusal's own message: no incident reference, nothing recorded.
    expect(JSON.stringify(refusal)).not.toContain("ERR-");
    expect(reports).toHaveLength(0);
  });

  it("rethrows an unclassified error, and a classified kind the route's table does not list, unchanged", () => {
    const plain = new Error("plain");
    expect(() => rejectMemberError({ err: plain, classify: classifyMemberError, statuses: { conflict: 409 } })).toThrow(plain);
    const conflict = new FakeMemberConflictError("clash");
    expect(() => rejectMemberError({ err: conflict, classify: classifyMemberError, statuses: { "not-found": 404 } })).toThrow(conflict);
  });

  it("uses String() for a classified non-Error throw", async () => {
    const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
    const refusal = await refusalOf(() => rejectMemberError({ err: "boom", classify: () => "validation", statuses: { validation: 400 } }, { reporter }));
    expect(refusal).toEqual({ status: 400, body: { error: "boom" } });
    expect(JSON.stringify(refusal)).not.toContain("ERR-");
    expect(reports).toHaveLength(0);
  });
});
