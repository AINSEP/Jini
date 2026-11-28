import assert from "node:assert/strict";
import type { PrincipalRepoPort } from "@jini-ai/core/contracts/site/user-management";
import { ensureSettingDefinitions, getEffective, InMemorySettingsRepo, set } from "@jini-ai/core/settings";
import { test } from "vitest";
import type { SeoFeaturedImagePort } from "../../ports.js";
import { ensureSeoSettingDefinitions, getSeoSettings, setSeoSettings, type SeoSettingsWriteDeps } from "../settings.js";

test("BUG Q-JB04-15: overlapping robots settings updates cannot store a directive neither editor submitted", async () => {
  const workspaceId = "ws";
  let nextId = 0;
  let secondCommitted = false;
  const deps: SeoSettingsWriteDeps = {
    settingsRepo: new InMemorySettingsRepo(),
    clock: { nowMs: () => 0 },
    ids: { newId: () => `setting-${++nextId}` },
    authorize: async () => ({ allowed: true, reason: "fixture" }),
    principals: {} as PrincipalRepoPort,
    media: { featuredImage: {} as SeoFeaturedImagePort },
    createPrincipalLookup: () => ({ findActiveById: async ({ id }) => ({ id }) }),
    getEffective,
    set: async (args, options) => {
      const result = await set(args, options);
      // After this independently committed write, let another editor finish
      // before the first editor's next write. A shared transaction has no gap
      // in which another editor could observe or replace one committed bit.
      if (args.input.key === "default_robots_noindex" && args.input.callerPrincipalId === "first" && !args.input.skipTransaction) {
        await write("second", false);
        secondCommitted = true;
      }
      return result;
    },
  };
  const write = (callerPrincipalId: string, value: boolean) => setSeoSettings(deps, {
    workspaceId, callerPrincipalId, patch: { defaultRobots: { noindex: value, nofollow: value } },
  });
  await ensureSeoSettingDefinitions({ ...deps, ensureSettingDefinitions }, { workspaceId, systemPrincipalId: "system" });
  await write("first", true);
  if (!secondCommitted) await write("second", false);

  const { defaultRobots } = await getSeoSettings(deps, { workspaceId });
  assert.deepEqual(defaultRobots, { noindex: false, nofollow: false });
});
