import { expect, it } from 'vitest';
import { agentPermissionRunOptions, changeAgentPermissions, grantedAgentCapabilities } from '../agent-permissions.js';

const allOff = changeAgentPermissions({ enabled: false });

it('grants every switch nobody changed and keeps a stored off', () => {
  expect(grantedAgentCapabilities({ saved: { shell: false } })).toMatchObject({ shell: false, fileWrite: true, web: true });
  expect(agentPermissionRunOptions({ agentId: 'claude', saved: { shell: false } })).toMatchObject({
    permissionMode: 'bypass', nativeToolAccess: true, cliParity: true, nativeCapabilities: { shell: false },
  });
});

it('locks the run to the host tools when every switch is off', () => {
  const options = agentPermissionRunOptions({ agentId: 'codex', saved: allOff });
  expect(options.allowedTools).toEqual(['mcp__jini__*']);
  expect(options.nativeToolAccess).not.toBe(true);
  expect(options.cliParity).not.toBe(true);
});

it('names an unknown switch', () => {
  expect(() => changeAgentPermissions({ enabled: true, key: 'sudo' })).toThrow('Unknown Agent permission "sudo"');
});
