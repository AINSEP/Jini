import { listSettingsDefinitions, readEffectiveSettings, readRawSetting } from "./read-service.js";
import { type SettingsWriteServiceDeps } from "./write-service.js";
import { clear } from "./write-values.js";
import { resetNamespace } from "./write-reset.js";
import type { SettingsService, SettingsPermissions } from "./route-policy.js";

/** Translate the CMS permission vocabulary to host policy before any write reaches the chokepoint. */
function withHostPermissions(
  { original, permissions }: { original: SettingsWriteServiceDeps; permissions: SettingsPermissions },
): SettingsWriteServiceDeps {
  const permissionMap = new Map([
    ["settings.global.write", permissions.writeGlobal],
    ["settings.workspace.write", permissions.writeWorkspace],
    ["settings.user.self.write", permissions.writeUserSelf],
    ["settings.user.write", permissions.writeUserOther],
    ["settings.reset.global", permissions.reset.global],
    ["settings.reset.workspace", permissions.reset.workspace],
    ["settings.reset.user", permissions.reset.user],
  ]);
  const deps: SettingsWriteServiceDeps = { ...original,
    authorize: (input) => {
      const permission = permissionMap.get(input.permission);
      if (permission === undefined) return Promise.resolve({ allowed: false, reason: "unknown_settings_permission" });
      return original.authorize({ ...input, permission });
    },
  };
  return deps;
}

/** Keep the CMS write chokepoint while translating its permission vocabulary to host policy.
 * Bind ledger reads, clear and reset; hosts must supply their validated setter to SettingsService.
 * Effective reads scan definitions and resolve each namespace key; mutations inherit CMS transactions/errors.
 * @complexity O(1) setup. Per operation: O(definitions + keys) reads, or O(batch size) writes.
 * @example createCmsSettingsService({ deps: cmsPorts, permissions });
 */
export function createCmsSettingsService(required: {
  deps: SettingsWriteServiceDeps; permissions: SettingsPermissions;
}): Omit<SettingsService, "set"> {
  const { deps: original, permissions } = required;
  const deps = withHostPermissions({ original, permissions });
  const repo = deps.repo;
  return {
    listDefinitions: (input) => listSettingsDefinitions({ repo, ...input }),
    effective: (input) => readEffectiveSettings({ repo, ...input }),
    raw: (input) => readRawSetting({ repo, ...input }),
    clear: (input) => clear({ deps, input }),
    reset: async (input) => {
      const definitions = await repo.listActiveDefinitions({ workspaceId: input.scope === "global" ? null : (input.workspaceId ?? input.authWorkspaceId ?? null) });
      const keys = definitions.filter((d) => d.namespace === input.namespace).map((d) => d.key);
      return resetNamespace({ deps, input, keysInNamespace: keys });
    },
  };
}
