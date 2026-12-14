/**
 * @file The versioned read seam for one addressed value layer.
 *
 * This is the same read the canonical write performs before it compares `expectedRevisionSeq`;
 * it is not an inheritance resolver and never consults another layer.
 */
import type { UUID } from '@jini-ai/core/primitives';
import type { SettingScope, SettingValueRecord, SettingsRepoPort } from '@jini-ai/core/settings';

/**
 * The stored row a write addresses, or `null`.
 *
 * A cleared row is returned (it still owns its revision); the resolver, not this read, decides
 * that a cleared row is absent.
 *
 * @example await readAddressedValue({ repo, settingId, scope: 'user', workspaceId, memberId });
 * @complexity O(1): one primary-key lookup.
 */
export async function readAddressedValue(required: {
  repo: SettingsRepoPort;
  settingId: UUID;
  scope: SettingScope;
  workspaceId: UUID;
  memberId: UUID;
}): Promise<SettingValueRecord | null> {
  const { repo, settingId } = required;
  if (required.scope === 'global') return repo.getGlobalValue(settingId);
  if (required.scope === 'workspace') return repo.getWorkspaceValue({ workspaceId: required.workspaceId, settingId });
  return repo.getUserValue({ workspaceId: required.workspaceId, principalId: required.memberId, settingId });
}
