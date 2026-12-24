import type { SettingsRepoPort } from "./ports.js";
import { listSettingsDefinitions } from "./read-service.js";
import { resolveDefinitionRaw } from "./settings.js";
import { SCOPE_BIT, type SettingDefinitionRecord, type SettingScope } from "./types.js";

/**
 * The keys a namespace reset at `scope` can touch, with the definition each one writes. A reset and
 * any host check that runs before it must share this selection, so neither can miss a key.
 *
 * Keys come from platform and workspace definitions (platform only for a global reset), and each is
 * resolved as the write will resolve it: a site definition takes precedence, and aliases collapse to
 * one entry per setting. Tombstones and settings without the requested scope are left out. Saved
 * values are not read.
 *
 * @complexity O(definitions + keys) repository reads.
 */
export async function listNamespaceResetKeys({ repo, namespace, scope, workspaceId }: {
  repo: SettingsRepoPort; namespace: string; scope: SettingScope; workspaceId: string | null;
}): Promise<Array<{ key: string; definition: SettingDefinitionRecord }>> {
  // Global values live in the platform partition. Site definitions cannot allow that scope.
  const partition = scope === "global" ? null : workspaceId;
  const definitions = partition === null
    ? await repo.listActiveDefinitions({ workspaceId: partition })
    : await listSettingsDefinitions({ repo, workspaceId: partition });
  const keys = new Set(definitions.filter((row) => row.namespace === namespace).map((row) => row.key));
  const selected = new Map<string, { key: string; definition: SettingDefinitionRecord }>();
  for (const key of keys) {
    // Resolve as the write will, so a site definition takes precedence and aliases share the same value.
    const definition = await resolveDefinitionRaw({ repo }, { namespace, key, workspaceId: partition });
    if (!definition || definition.status === "tombstone" || !(definition.scopes & SCOPE_BIT[scope])) continue;
    if (!selected.has(definition.settingId)) selected.set(definition.settingId, { key, definition });
  }
  return [...selected.values()];
}
