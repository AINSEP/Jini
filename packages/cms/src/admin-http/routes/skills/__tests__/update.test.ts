import { describe, expect, it } from "vitest";
import { skillUpdateApplyRoute, skillUpdateCheckRoute } from "../update.js";
import { FakeSkillInputError, isSkillInputError, PRINCIPAL, recordingAuthorize, refusalOf, signal, SKILLS_AUTH, WORKSPACE_ID } from "./helpers.js";

const COMMIT = "a".repeat(40);
const found = { updateAvailable: true, commit: COMMIT, installedCommit: "b".repeat(40), locallyEdited: false, changes: [] };

describe("skill update routes", () => {
  it("authorizes, then checks and applies the named commit in the served workspace", async () => {
    const { authorize, calls } = recordingAuthorize();
    const applied: unknown[] = [];
    const check = await skillUpdateCheckRoute.handle({ input: { toolId: "skill_a" }, context: PRINCIPAL, authorize,
      deps: { workspaceId: WORKSPACE_ID, checkSkillUpdate: async () => found, isSkillInputError } }, { signal });
    const apply = await skillUpdateApplyRoute.handle({ input: { toolId: "skill_a", body: { commit: COMMIT } }, context: PRINCIPAL, authorize,
      deps: { workspaceId: WORKSPACE_ID, applySkillUpdate: async (input) => { applied.push(input); }, isSkillInputError } }, { signal });
    expect(check).toEqual({ ok: true, value: { update: found } });
    expect(apply).toEqual({ ok: true, value: { updated: true } });
    expect(applied).toEqual([{ workspaceId: WORKSPACE_ID, toolId: "skill_a", commit: COMMIT }]);
    expect(calls).toEqual([...SKILLS_AUTH, ...SKILLS_AUTH]);
  });

  it("says where an edited old copy was kept", async () => {
    const apply = await skillUpdateApplyRoute.handle({ input: { toolId: "skill_a", body: { commit: COMMIT } }, context: PRINCIPAL, authorize: recordingAuthorize().authorize,
      deps: { workspaceId: WORKSPACE_ID, applySkillUpdate: async () => ({ previousCopy: "/kept/responder-1" }), isSkillInputError } }, { signal });
    expect(apply).toEqual({ ok: true, value: { updated: true, previousCopy: "/kept/responder-1" } });
  });

  it("refuses a body without exactly the commit, and relays the installer's refusal", async () => {
    const run = (body: unknown) => skillUpdateApplyRoute.handle({ input: { toolId: "skill_a", body }, context: PRINCIPAL, authorize: recordingAuthorize().authorize,
      deps: { workspaceId: WORKSPACE_ID, applySkillUpdate: async () => { throw new FakeSkillInputError("moved on"); }, isSkillInputError } }, { signal });
    for (const body of [undefined, {}, { commit: COMMIT, extra: 1 }]) expect((await refusalOf(() => run(body))).status).toBe(400);
    expect(await refusalOf(() => run({ commit: COMMIT }))).toMatchObject({ status: 400, body: { error: "moved on" } });
  });
});
