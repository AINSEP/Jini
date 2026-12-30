import type { SkillUpdateCheck } from "@jini-ai/core/contracts/site/installed-skill";
import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import { authorizeSkills, rejectSkillInput, rejectSkillInputError, skillToolIdParam, type SkillInputErrorTest, type SkillRoutePrincipal } from "./shared.js";

/** Reads what the skill's recorded source has that the installed copy lacks. Injected: the installer. */
type SkillUpdateCheckFn = (required: { workspaceId: string; toolId: string }) => Promise<SkillUpdateCheck>;
/** Replaces the installed copy with the checked commit; a failure leaves it as it was. Injected. */
type SkillUpdateApplyFn = (required: { workspaceId: string; toolId: string; commit: string }) => Promise<unknown>;

/** The deps the check route reads. */
export interface SkillUpdateCheckRouteDeps {
  workspaceId: string;
  checkSkillUpdate: SkillUpdateCheckFn;
  isSkillInputError: SkillInputErrorTest;
}
/** The deps the apply route reads. */
export interface SkillUpdateApplyRouteDeps {
  workspaceId: string;
  applySkillUpdate: SkillUpdateApplyFn;
  isSkillInputError: SkillInputErrorTest;
}

const PATH = "/api/admin/v1/workspaces/:workspaceId/skills/:toolId/update";

/** GET the pending update of one installed skill. Changes nothing. */
export const skillUpdateCheckRoute = defineJsonRoute<{ toolId: string }, { update: SkillUpdateCheck }, SkillUpdateCheckRouteDeps, SkillRoutePrincipal>({
  method: "get",
  path: PATH,
  parse: (raw) => ok({ value: { toolId: skillToolIdParam(raw.params) } }),
  handle: async ({ input, deps, authorize }) => {
    await authorizeSkills({ authorize });
    try {
      return ok({ value: { update: await deps.checkSkillUpdate({ workspaceId: deps.workspaceId, toolId: input.toolId }) } });
    } catch (err) {
      return rejectSkillInputError({ err, isSkillInputError: deps.isSkillInputError });
    }
  },
});

/** The commit the caller was shown; the body carries nothing else. */
function checkedCommit({ body }: { body: unknown }): string {
  const commit = body && typeof body === "object" ? (body as { commit?: unknown }).commit : undefined;
  if (typeof commit !== "string" || Object.keys(body as object).length !== 1) rejectSkillInput({ message: "Send only the commit the update check returned." });
  return commit;
}

/** POST one update, naming the checked commit. */
export const skillUpdateApplyRoute = defineJsonRoute<{ toolId: string; body: unknown }, { updated: true }, SkillUpdateApplyRouteDeps, SkillRoutePrincipal>({
  method: "post",
  path: PATH,
  parse: (raw) => ok({ value: { toolId: skillToolIdParam(raw.params), body: raw.body } }),
  handle: async ({ input, deps, authorize }) => {
    await authorizeSkills({ authorize });
    const commit = checkedCommit({ body: input.body });
    try {
      await deps.applySkillUpdate({ workspaceId: deps.workspaceId, toolId: input.toolId, commit });
      return ok({ value: { updated: true as const } });
    } catch (err) {
      return rejectSkillInputError({ err, isSkillInputError: deps.isSkillInputError });
    }
  },
});
