import { getEffective, resolveDefinition } from "./settings.js";
import type { SettingsRepoPort } from "./ports.js";
import type { EffectiveSettingRow, RawSetting } from "./route-policy.js";
import type { SettingDefinitionRecord } from "./types.js";

/** Platform definitions precede workspace definitions, preserving first-seen key order. */
export async function listSettingsDefinitions({ repo, workspaceId }: {
  repo: SettingsRepoPort; workspaceId: string;
}): Promise<SettingDefinitionRecord[]> {
  const [platform, workspace] = await Promise.all([
    repo.listActiveDefinitions({ workspaceId: null }), repo.listActiveDefinitions({ workspaceId }),
  ]);
  return [...platform, ...workspace];
}

/** Resolve each distinct key sequentially, preserving the existing per-key repository reads.
 * O(definitions + keys) work with one effective lookup per key; authorization stays with callers.
 */
export async function readEffectiveSettings({ repo, namespace, workspaceId, principalId }: {
  repo: SettingsRepoPort; namespace: string; workspaceId: string; principalId: string | undefined;
}): Promise<EffectiveSettingRow[]> {
  const definitions = await listSettingsDefinitions({ repo, workspaceId });
  const keys = new Set(definitions.filter((d) => d.namespace === namespace).map((d) => d.key));
  const data: EffectiveSettingRow[] = [];
  for (const key of keys) {
    const result = await getEffective({ deps: { repo }, namespace, key, scopeContext: { workspaceId, principalId } });
    if (result) data.push({ key, value: result.value, sourceLayer: result.sourceLayer, defVersion: result.defVersion });
  }
  return data;
}

/** Resolve before reading the three raw layers in parallel; cleared rows project to null. */
export async function readRawSetting({ repo, namespace, key, workspaceId, principalId }: {
  repo: SettingsRepoPort; namespace: string; key: string; workspaceId: string; principalId: string | undefined;
}): Promise<RawSetting | null> {
  const definition = await resolveDefinition({ repo }, { namespace, key, workspaceId });
  if (!definition) return null;
  const settingId = definition.settingId;
  const records = await Promise.all([
    repo.getGlobalValue(settingId), repo.getWorkspaceValue({ workspaceId, settingId }),
    principalId ? repo.getUserValue({ workspaceId, principalId, settingId }) : Promise.resolve(null),
  ]);
  const values = records.map((r) => r?.state === "set" ? r.valueJson : null);
  return { key: `${namespace}.${key}`, global: values[0], workspace: values[1], user: values[2], default: definition.defaultValue };
}
