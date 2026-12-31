import { requireInputRecord, ToolInputError, type AgentToolDefinition, type AgentToolSideEffect, type ToolHandler } from "@jini-ai/core";
import { SkillInputError } from "../install/index.js";
import { applySkillUpdate, checkSkillUpdate, type SkillSiteContext } from "./install-service.js";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";

/**
 * @file `skills_check_update` and `skills_update` — a skill installed from GitHub never updates by
 * itself: the first reads what the source has, the second applies the commit the first returned.
 * Same permission and no confirmation card, as `skills_install`.
 */

export const SKILLS_CHECK_UPDATE_TOOL_ID = "skills_check_update";
export const SKILLS_UPDATE_TOOL_ID = "skills_update";

const TOOL_ID_PROPERTY = { type: "string", minLength: 1, description: "The installed skill's tool id, e.g. skill_my_skill." } as const;

export const updateCatalog: AgentToolDefinition[] = [{
  name: SKILLS_CHECK_UPDATE_TOOL_ID,
  purpose: "Check whether a skill installed from GitHub has a newer version, and show what would change.",
  description: `Check a skill installed from GitHub for a newer commit of its folder and compare that with the installed copy. Changes nothing.
Use when: The user asks whether a skill is up to date, what changed in it upstream, or before updating it.
Don't use when: The user wants to install a skill — use skills_install instead; or the skill was uploaded, so it has no source to check.
Arguments: Required toolId (the installed skill's tool id); no other properties are accepted.
Returns: { updateAvailable, commit, installedCommit, locallyEdited, changes: [{ path, change: "added" | "removed" | "changed", diff?, binary? }] } where changes go from the installed copy to the source, locallyEdited means the installed copy no longer matches what was installed, and commit is what skills_update takes.
Side effects: Reads the skill's files and requests its recorded repository from api.github.com.
Fails when: The host denies admin.assistant.use, toolId is missing or extra keys are supplied (ToolInputError), the skill is unknown or was not installed from GitHub (ToolInputError), GitHub refuses the request (ToolInputError), or the AbortSignal is aborted.`,
  sideEffects: "none",
  authorization: { permission: "admin.assistant.use" },
  inputExample: { toolId: "skill_my_skill" },
  usageNotes: "Replace the example with an installed skill's tool id. Show the person the changes before updating.",
  inputSchema: { type: "object", additionalProperties: false, required: ["toolId"], properties: { toolId: TOOL_ID_PROPERTY } },
}, {
  name: SKILLS_UPDATE_TOOL_ID,
  purpose: "Update a skill installed from GitHub to the commit that was checked.",
  description: `Replace an installed GitHub skill with the commit skills_check_update returned.
Use when: The user asks to update a skill after its changes were checked with skills_check_update.
Don't use when: Nothing was checked yet — use skills_check_update instead; or the user wants a new skill — use skills_install instead.
Arguments: Required toolId (the installed skill's tool id) and commit (the 40-character commit the check returned); no other properties are accepted.
Returns: { workspaceId, toolId, commit, updated: true, previousCopy? }. previousCopy is the folder holding the old copy; it is present when that copy differed from what was installed (or could not be compared). Tell the person where it is, or merge their edits from it back into the skill.
Side effects: Fetches the skill at that commit, validates it, and replaces the installed files; an old copy the person had edited is kept outside the loaded skills and any other old copy is deleted; the skill keeps its enabled state; executes no code and does not require a confirmation card. A failed update leaves the installed copy as it was.
Fails when: The host denies admin.assistant.use, an argument is missing or extra keys are supplied (ToolInputError), the source moved since the check, the new version fails validation or renames the skill, or the skill was not installed from GitHub (ToolInputError), or the AbortSignal is aborted.`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: "admin.assistant.use" },
  inputExample: { toolId: "skill_my_skill", commit: "0000000000000000000000000000000000000000" },
  usageNotes: "Pass the commit from skills_check_update unchanged. Tell the person first when locallyEdited was true. When previousCopy is returned, tell them where their old copy is.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["toolId", "commit"],
    properties: { toolId: TOOL_ID_PROPERTY, commit: { type: "string", pattern: "^[a-f0-9]{40}$", description: "The commit skills_check_update returned." } },
  },
}];

export const updateDerivedRisk: ReadonlyArray<readonly [string, AgentToolSideEffect]> = [
  // -> checkSkillUpdate: reads the installed folder and api.github.com.
  [SKILLS_CHECK_UPDATE_TOOL_ID, "none"],
  // -> applySkillUpdate: replaces the installed skill folder; no code runs.
  [SKILLS_UPDATE_TOOL_ID, "mutates-durable-state"],
];

/** Exactly the named non-empty strings; anything else is the caller's mistake. */
function stringArguments<Key extends string>({ input, keys }: { input: unknown; keys: readonly Key[] }): Record<Key, string> {
  const record = requireInputRecord({ input });
  const complete = keys.every(key => typeof record[key] === "string" && (record[key] as string).trim() !== "");
  if (!complete || Object.keys(record).length !== keys.length) throw new ToolInputError({ message: `${keys.join(" and ")} must be the only arguments, each a non-empty string.` });
  return Object.fromEntries(keys.map(key => [key, (record[key] as string).trim()])) as Record<Key, string>;
}

/** What the update tools need: the part of the install tool's deps they use. */
export interface SkillsUpdateToolDeps extends SkillSiteContext {
  readonly workspaceId: string;
  readonly authorize: AuthorizeFn;
  readonly skillFetch?: typeof fetch | undefined;
}

export function updateHandlers(deps: SkillsUpdateToolDeps): Record<string, ToolHandler> {
  const handler = <Key extends string>(keys: readonly Key[], work: (args: Record<Key, string>) => Promise<unknown>): ToolHandler => async (ctx) => {
    await deps.skillLayout.host.requireToolPermission({ authorize: deps.authorize, workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.assistant.use" }, { entityType: "skill" });
    const args = stringArguments({ input: ctx.input, keys });
    ctx.signal.throwIfAborted();
    try {
      return await work(args);
    } catch (error) {
      if (error instanceof SkillInputError) {
        throw new ToolInputError({ message: error.message });
      }
      throw error;
    }
  };
  const transport = deps.skillFetch ? { fetchImpl: deps.skillFetch } : {};
  return {
    [SKILLS_CHECK_UPDATE_TOOL_ID]: handler(["toolId"], ({ toolId }) => checkSkillUpdate({ ...deps, toolId }, transport)),
    [SKILLS_UPDATE_TOOL_ID]: handler(["toolId", "commit"], ({ toolId, commit }) => applySkillUpdate({ ...deps, toolId, commit }, transport)),
  };
}
