import { expect, it } from 'vitest';
import { antigravityAgentDef } from '../defs/antigravity/index.js';
import { claudeAgentDef } from '../defs/claude/index.js';
import { codexAgentDef } from '../defs/codex/index.js';
import { opencodeAgentDef } from '../defs/opencode/index.js';
import { opencodeAcpAgentDef } from '../defs/opencode-acp/index.js';
import { assessNativeToolPolicy, checkReadOnlyLaunch, planRun, resolveNativeToolPolicy } from '../native-tool-policy.js';

it.each(['OpenCode', 'another CLI'])('names only the unsupported OFF switch for %s', name => {
  expect(assessNativeToolPolicy({ def: { name }, policy: { nativeToolAccess: true, cliParity: true,
    permissionMode: 'bypass', nativeCapabilities: { shell: true, userMcp: false } } })).toBe(
    `${name} can't run with 'Your MCP servers' off. Turn it on in gear → More settings → Agent permissions, or choose an available agent that supports these limits.`);
});

it('does not reject supported adapters, unrestricted parity, or a standalone unspecified policy', () => {
  expect(assessNativeToolPolicy({ def: { name: 'Claude', supportsNativeToolAccess: true }, policy: {
    nativeToolAccess: false, nativeCapabilities: { userMcp: false } } })).toBeNull();
  expect(assessNativeToolPolicy({ def: { name: 'Another CLI' }, policy: {
    nativeToolAccess: true, cliParity: true, permissionMode: 'bypass' } })).toBeNull();
  expect(assessNativeToolPolicy({ def: { name: 'Another CLI' }, policy: {} })).toBeNull();
});

it('never lets parity override the master lock, a restricted run, or an unknown explicit OFF', () => {
  for (const policy of [
    { nativeToolAccess: false, cliParity: true, permissionMode: 'bypass' as const },
    { nativeToolAccess: true, cliParity: true, permissionMode: 'restricted' as const },
    { nativeCapabilities: JSON.parse('{"futureSwitch":false}') },
  ]) expect(assessNativeToolPolicy({ def: { name: 'Another CLI' }, policy })).toMatch(/can't run/);
});

it('preserves explicit host limits even for a definition requiring full access', () => {
  const limits = { nativeToolAccess: false, permissionMode: 'restricted' as const,
    nativeCapabilities: { shell: false, userMcp: false } };
  expect(resolveNativeToolPolicy({ def: antigravityAgentDef, policy: limits })).toBe(limits);
  expect(assessNativeToolPolicy({ def: antigravityAgentDef, policy: limits })).toMatch(/can't run/);
  for (const def of [claudeAgentDef, codexAgentDef]) {
    expect(resolveNativeToolPolicy({ def, policy: limits })).toBe(limits);
    expect(assessNativeToolPolicy({ def, policy: limits })).toBeNull();
  }
});

const allOn = { shell: true, fileWrite: true, userMcp: true, subagents: true, userSettings: true, web: true, workflows: true, loginEnvironment: true };
it.each(Object.keys(allOn))('runs OpenCode without a private folder when only %s is off', key => {
  const policy = { nativeToolAccess: true, cliParity: true, permissionMode: 'bypass' as const, nativeCapabilities: { ...allOn, [key]: false } };
  for (const def of [opencodeAgentDef, opencodeAcpAgentDef]) {
    expect(assessNativeToolPolicy({ def, policy })).toBeNull();
    expect(planRun({ def, policy })).toMatchObject({ verdict: 'RUN', loadsOwn: key !== 'userMcp' });
  }
});

it('still refuses what OpenCode can not promise without a private folder', () => {
  const def = opencodeAgentDef;
  expect(assessNativeToolPolicy({ def, policy: { nativeToolAccess: false } })).toMatch(/can't run/);
  expect(assessNativeToolPolicy({ def, policy: { nativeCapabilities: JSON.parse('{"futureSwitch":false}') } })).toMatch(/can't run/);
  expect(planRun({ def, policy: { nativeCapabilities: JSON.parse('{"futureSwitch":false,"userMcp":false}') } })).toMatchObject({ verdict: 'ASK', keys: ['futureSwitch'] });
  expect(planRun({ def, policy: { nativeCapabilities: { userMcp: false } }, host: { isolationBlocked: true } })).toMatchObject({ verdict: 'ASK', keys: ['userMcp'] });
  expect(checkReadOnlyLaunch({ def })).toMatchObject({ supported: false });
});

it('keeps the other refusals of OpenCode when a switch it can limit is off', () => {
  for (const def of [opencodeAgentDef, opencodeAcpAgentDef]) {
    for (const rest of [{ cliParity: false, permissionMode: 'bypass' as const }, { cliParity: true, permissionMode: 'restricted' as const }]) {
      expect(assessNativeToolPolicy({ def, policy: { nativeToolAccess: true, ...rest, nativeCapabilities: { ...allOn, shell: false } } }))
        .toBe(`${def.name} can't run with this chat's CLI tool limits. Turn on 'Full CLI access' in gear → More settings → Agent permissions, or choose an available agent that supports these limits.`);
    }
  }
});

it('names only the switch OpenCode does not know when a known one is off too', () => {
  const policy = { nativeCapabilities: JSON.parse('{"shell":false,"futureSwitch":false}') };
  expect(assessNativeToolPolicy({ def: opencodeAgentDef, policy })).toMatch(/can't run with 'futureSwitch' off\. Turn it on/);
});
