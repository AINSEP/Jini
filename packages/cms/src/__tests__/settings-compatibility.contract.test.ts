import { expandManifest } from "../../../../scripts/lib/exports-map.mjs";
import { expect, it } from "vitest";
import * as settings from "@jini-ai/core/settings";
import { readFileSync } from "node:fs";
import { ToolPermissionDeniedError, adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core";
import * as legacySettings from "../settings/index.js";
import { ForbiddenError } from "../core/commands/command.js";
import * as legacyPermissions from "@jini-ai/core/tool-permissions";

it("keeps every settings compatibility export identical to its core owner", () => {
  // Identity matters for caches, error instanceof checks and revision/write service wiring.
  expect(Object.keys(legacySettings).sort()).toEqual(Object.keys(settings).sort());
  for (const key of Object.keys(settings)) expect(Reflect.get(legacySettings, key)).toBe(Reflect.get(settings, key));
  const manifest = expandManifest(JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")), new URL("../../package.json", import.meta.url));
  expect(manifest.exports["./settings"]).toEqual({ types: "./dist/settings/index.d.ts", import: "./dist/settings/index.js", default: "./dist/settings/index.js" });
  expect(manifest.jini.entries["./settings"]).toBe("universal");
  expect(Object.hasOwn(manifest.exports, "./settings/express")).toBe(false);
  expect(Object.hasOwn(manifest.jini.entries, "./settings/express")).toBe(false);
});

it("preserves permission denial identity, exact message and entity scope across CMS and core", async () => {
  expect(ForbiddenError).toBe(ToolPermissionDeniedError);
  expect(ForbiddenError.name).toBe("ForbiddenError");
  expect(legacyPermissions.requireToolPermission).toBe(requireToolPermission);
  expect(legacyPermissions.adaptLegacyAuthorize).toBe(adaptLegacyAuthorize);
  const requests: unknown[] = [];
  const authorize = adaptLegacyAuthorize({ authorize: async request => {
    requests.push(request);
    return { allowed: false, reason: "no_grant" };
  } });
  const denied = requireToolPermission({ authorize, principalId: "caller", workspaceId: "workspace", permission: "settings.read" }, { entityType: "setting-value" });
  await expect(denied).rejects.toBeInstanceOf(ForbiddenError);
  await expect(denied).rejects.toMatchObject({
    message: "principal 'caller' is not authorized for 'settings.read' (no_grant)",
    permission: "settings.read", reason: "no_grant",
  });
  expect(requests).toEqual([{ principalId: "caller", workspaceId: "workspace", permission: "settings.read", entityType: "setting-value" }]);
});
