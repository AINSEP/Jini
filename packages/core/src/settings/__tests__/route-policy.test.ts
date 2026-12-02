import { expect, it, vi } from 'vitest';
import {
  resolveTargetWorkspaceId, resolveUserLayerReadTarget, settingsWritePermission,
  type Authorize, type SettingsPermissions,
} from '../route-policy.js';

it('pins writes to the authorized workspace and rejects contradictory targets even on global writes', () => {
  for (const bodyWorkspaceId of [undefined, null, '', 'workspace-2']) {
    expect(resolveTargetWorkspaceId({ workspaceId: 'workspace-2', input: { bodyWorkspaceId, scope: 'workspace' } }))
      .toEqual({ ok: true, workspaceId: 'workspace-2' });
  }
  expect(resolveTargetWorkspaceId({ workspaceId: 'workspace-2', input: { bodyWorkspaceId: 'workspace-2', scope: 'global' } }))
    .toEqual({ ok: true, workspaceId: undefined });

  expect(resolveTargetWorkspaceId({ workspaceId: 'workspace-2', input: { bodyWorkspaceId: 'workspace-3', scope: 'global' } }))
    .toEqual({ ok: false, error: "workspaceId 'workspace-3' does not match this route's workspace; a settings write cannot target another workspace" });
});

it.each([
  ['global', 'bea', 'host.global'],
  ['workspace', 'bea', 'host.workspace'],
  ['user', undefined, 'host.self'],
  ['user', 'ana', 'host.self'],
  ['user', 'bea', 'host.other'],
] as const)('selects the %s write grant for target %s', (scope, targetPrincipalId, expected) => {
  const permissions: SettingsPermissions = {
    read: 'host.read', readRaw: 'host.raw', readDefinitions: 'host.definitions', readOtherUser: 'host.read.other',
    manageDefinitions: 'host.manage', writeGlobal: 'host.global', writeWorkspace: 'host.workspace',
    writeUserSelf: 'host.self', writeUserOther: 'host.other',
    reset: { global: 'host.reset.global', workspace: 'host.reset.workspace', user: 'host.reset.user' },
  };
  expect(settingsWritePermission({ permissions, scope, callerPrincipalId: 'ana', targetPrincipalId })).toBe(expected);
});

it('reads own settings without a cross-user grant and checks the caller’s grant before reading another user', async () => {
  const authorize = vi.fn<Authorize>()
    .mockResolvedValueOnce({ allowed: false, reason: 'Grant required to read Bea’s settings' })
    .mockResolvedValueOnce({ allowed: true, reason: 'Owner grant' });
  const deps = { workspaceId: 'workspace-2', authorize, permission: 'settings.read.other' };
  const read = (requestedPrincipalId: string | undefined) => resolveUserLayerReadTarget({
    deps, input: { requestedPrincipalId, callerPrincipalId: 'ana' },
  });
  expect(await read(undefined)).toEqual({ allowed: true, principalId: undefined });
  expect(await read('ana')).toEqual({ allowed: true, principalId: 'ana' });
  expect(authorize).not.toHaveBeenCalled();
  expect(await read('bea')).toEqual({ allowed: false, reason: 'Grant required to read Bea’s settings' });
  expect(await read('bea')).toEqual({ allowed: true, principalId: 'bea' });
  const request = { principalId: 'ana', workspaceId: 'workspace-2', permission: 'settings.read.other', entityType: 'setting-value' };
  expect(authorize.mock.calls).toEqual([[request], [request]]);
});
