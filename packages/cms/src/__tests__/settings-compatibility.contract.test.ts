import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ToolPermissionDeniedError, adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core";
import { ForbiddenError } from "../core/commands/command.js";
import * as legacyPermissions from "@jini-ai/core/tool-permissions";

it("exposes settings only through the core owner", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  for (const subpath of ["./settings", "./settings/express"]) {
    expect(Object.hasOwn(manifest.exports, subpath)).toBe(false);
    expect(Object.hasOwn(manifest.jini.entries, subpath)).toBe(false);
  }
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
