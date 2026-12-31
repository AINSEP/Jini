import { expect, it } from 'vitest';
import { isolatedOpenCodeEnv } from '../../env.js';
import { planConfigHome } from '../opencode/config-home.js';
import { isolatedOpenCodePermissions, type OpenCodeLaunchPolicy } from '../opencode/mcp-config.js';
import { opencodeAgentDef } from '../opencode/index.js';

const rules = (policy: OpenCodeLaunchPolicy) => Object.entries(isolatedOpenCodePermissions(policy));
const providers = { admitted: {} };

it('allows by default with full access, with denies after the defaults', () => {
  expect(rules({ permissionMode: 'bypass' })).toEqual([['*', 'allow'], ['jini_*', 'allow']]);
});

it.each([
  ['shell', ['bash']],
  ['fileWrite', ['edit', 'write', 'patch', 'apply_patch']],
  ['subagents', ['task']],
  ['web', ['webfetch', 'websearch']],
  ['workflows', ['plan_enter', 'plan_exit', 'todowrite']],
  ['userSettings', ['skill']],
] as const)('denies the tools of %s switched off with full access', (key, tools) => {
  expect(rules({ permissionMode: 'bypass', nativeCapabilities: { [key]: false } }))
    .toEqual([['*', 'allow'], ['jini_*', 'allow'], ...tools.map(tool => [tool, 'deny'])]);
});

it.each(['userMcp', 'loginEnvironment'] as const)('adds no rule for %s, which names no tool', key => {
  expect(rules({ permissionMode: 'bypass', nativeCapabilities: { [key]: false } })).toEqual([['*', 'allow'], ['jini_*', 'allow']]);
});

it('denies each disallowed name, also under the key OpenCode checks', () => {
  const denied = isolatedOpenCodePermissions({ permissionMode: 'bypass',
    disallowedTools: ['write', 'Bash', 'Agent', 'WebFetch', 'mcp__jini__send', 'mcp__other'] });
  expect(denied).toMatchObject(Object.fromEntries(['write', 'edit', 'Bash', 'bash', 'Agent', 'task', 'WebFetch', 'webfetch',
    'mcp__jini__send', 'jini_send', 'mcp__other', 'other_*'].map(name => [name, 'deny'])));
  expect(Object.keys(denied).indexOf('jini_send')).toBeGreaterThan(Object.keys(denied).indexOf('jini_*'));
});

it.each(['bypass', 'restricted'] as const)('denies by default with native access off or an allow-list in %s', permissionMode => {
  expect(rules({ permissionMode, nativeToolAccess: false, allowedTools: ['bash'] })).toEqual([['*', 'deny'], ['jini_*', 'allow']]);
  expect(rules({ permissionMode, allowedTools: ['read'] })).toEqual([['*', 'deny'], ['jini_*', 'allow'], ['read', 'allow']]);
});

it('keeps the restricted document as it was', () => {
  expect(rules({ permissionMode: 'restricted', nativeCapabilities: { web: false }, disallowedTools: ['write'] }))
    .toEqual([['*', 'ask'], ['jini_*', 'allow'], ['webfetch', 'deny'], ['websearch', 'deny'], ['write', 'deny']]);
});

it.each([['restricted', 'true'], ['bypass', undefined]] as const)('runs a %s private home with pure mode %s', (permissionMode, pure) => {
  const env = isolatedOpenCodeEnv({ env: { OPENCODE_PURE: 'inherited', OPENCODE_PERMISSION: '"allow"' }, home: '/private', providers, policy: { permissionMode } });
  expect(env.OPENCODE_PURE).toBe(pure);
  expect(env.OPENCODE_PERMISSION).toBeUndefined();
  expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('true');
});

const plan = (policy: Parameters<typeof planConfigHome>[0]['policy']) =>
  planConfigHome({ def: opencodeAgentDef, policy: { openCodeIsolatedProviders: providers, ...policy } });

it('accepts both permission modes for a new session only', () => {
  expect([plan({ permissionMode: 'bypass' }), plan({ permissionMode: 'restricted' })]).toEqual([true, true]);
  expect(plan({ permissionMode: 'bypass', resumeSessionId: 'other-home' })).toContain('requires a new OpenCode session');
  expect(plan({})).toContain('restricted or bypass permission mode');
});

it('refuses a selector that full access can not deny', () => {
  expect(plan({ permissionMode: 'bypass', disallowedTools: ['bash', 'Read(/secret)'] })).toContain('can not deny "Read(/secret)"');
  expect(plan({ permissionMode: 'restricted', disallowedTools: ['Read(/secret)'] })).toBe(true);
});
