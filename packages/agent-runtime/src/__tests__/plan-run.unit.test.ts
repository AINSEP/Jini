import assert from 'node:assert/strict';
import { expect, it } from 'vitest';
import { LOCAL_HOST_DEFAULT_PERMISSIONS, planRun, resolveNativeToolPolicy } from '../native-tool-policy.js';
import { AGENT_DEFS } from '../registry.js';
import { antigravityAgentDef } from '../defs/antigravity/index.js';
const policy = { nativeToolAccess: true, cliParity: true, permissionMode: 'bypass' as const,
  nativeCapabilities: { shell: true, fileWrite: true, userMcp: false, subagents: true,
    userSettings: true, web: true, workflows: true, loginEnvironment: true } };
it('does not silently grant Antigravity any capability', () => {
  expect(resolveNativeToolPolicy({ def: antigravityAgentDef, policy })).toBe(policy);
  expect(planRun({ def: antigravityAgentDef, policy })).toMatchObject({ verdict: 'ASK', keys: ['userMcp'] });
});
it('plans every registered CLI conservatively without refusing it', () => {
  for (const def of AGENT_DEFS) {
    const result = planRun({ def, policy });
    expect(['RUN', 'ASK', 'SETUP']).toContain(result.verdict);
    if (result.verdict === 'RUN') expect(result.loadsOwn).toBe(false);
  }
});
it('unknown isolation asks; stamped per-run isolation excludes personal sources', () => {
  const def = { name: 'Test', supportsNativeToolAccess: true };
  expect(planRun({ def, policy })).toMatchObject({ verdict: 'ASK', keys: ['userMcp'] });
  expect(planRun({ def: { ...def, mcpIsolation: { perRun: 'test@2026-11-05' } }, policy })).toMatchObject({ verdict: 'RUN', loadsOwn: false });
  expect(planRun({ def: { ...def, mcpIsolation: { perRun: 'test@2026-11-05' } }, policy, host: { isolationBlocked: true } })).toMatchObject({ verdict: 'ASK', why: 'isolation_blocked' });
  // Unset inherits personal MCP (owner 2026-11-30), so a per-run claim does not cover it: ask.
  const unset = { ...policy, nativeCapabilities: { shell: true } };
  expect(planRun({ def: { ...def, mcpIsolation: { perRun: 'test@2026-11-05' } }, policy: unset })).toMatchObject({ verdict: 'ASK', keys: ['userMcp'] });
  // The master switch off also counts as personal MCP off.
  expect(planRun({ def: { ...def, mcpIsolation: { perRun: 'test@2026-11-05' } }, policy: { nativeToolAccess: false } })).toMatchObject({ verdict: 'RUN', loadsOwn: false });
});
it('host locks never present an owner Allow, unknown auth can proceed, and missing setup is named', () => {
  const def = { name: 'Test' };
  expect(planRun({ def, policy, host: { locked: 'hosted' } })).toMatchObject({ verdict: 'SETUP', reason: 'host_locked' });
  expect(planRun({ def, policy, host: { installed: false } })).toEqual({ verdict: 'SETUP', reason: 'not_installed' });
  expect(planRun({ def, policy, host: { auth: 'missing' } })).toEqual({ verdict: 'SETUP', reason: 'not_signed_in' });
  expect(planRun({ def, policy, host: { auth: 'unknown' } }).verdict).toBe('ASK');
});
it('collects every unsupported off switch and admits own tools only after explicit Allow', () => {
  expect(planRun({ def: { name: 'Test' }, policy: { nativeToolAccess: false, nativeCapabilities: { shell: false, fileWrite: false, userMcp: false } } })).toMatchObject({ verdict: 'ASK', keys: ['enabled', 'shell', 'fileWrite', 'userMcp'] });
  expect(planRun({ def: { name: 'Test' }, policy: { nativeToolAccess: true, nativeCapabilities: { userMcp: true } } })).toMatchObject({ verdict: 'RUN', loadsOwn: true });
});
it('asks only for the master switch when a no-client CLI policy names no capabilities at all', () => {
  const def = { name: 'Test', mcpIsolation: 'no-client' as const };
  expect(planRun({ def, policy: { nativeToolAccess: false } })).toEqual({ verdict: 'ASK', keys: ['enabled'] });
  expect(planRun({ def, policy: { nativeToolAccess: true } })).toEqual({ verdict: 'RUN', loadsOwn: false, bridged: false });
});

it('keeps own-list and host-lock invariants across every definition and capability combination', () => {
  const keys = Object.keys(policy.nativeCapabilities) as (keyof typeof policy.nativeCapabilities)[];
  for (const def of AGENT_DEFS) for (let bits = 0; bits < 256; bits++) {
    const nativeCapabilities = Object.fromEntries(keys.map((key, index) => [key, Boolean(bits & (1 << index))]));
    const candidate = { ...policy, nativeCapabilities };
    const result = planRun({ def, policy: candidate });
    const context = `${def.id} with capability mask ${bits}`;
    if (result.verdict === 'RUN' && result.loadsOwn) assert.equal(nativeCapabilities.userMcp, true, context);
    if (result.verdict === 'ASK') {
      assert.equal(planRun({ def, policy: candidate, host: { locked: 'not_owner' } }).verdict, 'SETUP', context);
      if (!def.supportsNativeToolAccess) for (const key of keys) {
        if (key !== 'userMcp' && !nativeCapabilities[key]) assert.ok(result.keys.includes(key), `${context} must ask for ${key}`);
      }
    }
  }
});

it('host-defaults.fixture.contract plans every CLI against the exported consumer defaults', () => {
  // owner decision 2026-11-30: every local-owner capability defaults ON.
  expect(LOCAL_HOST_DEFAULT_PERMISSIONS).toEqual({ enabled: true, capabilities: {
    shell: true, fileWrite: true, userMcp: true, subagents: true, userSettings: true,
    web: true, workflows: true, loginEnvironment: true,
  } });
  const { enabled, capabilities } = LOCAL_HOST_DEFAULT_PERMISSIONS;
  for (const def of AGENT_DEFS) {
    const result = planRun({ def, policy: { nativeToolAccess: enabled, nativeCapabilities: capabilities } });
    expect(result).toEqual({ verdict: 'RUN', loadsOwn: def.mcpIsolation !== 'no-client',
      bridged: Boolean(def.externalMcpInjection || def.mcpHttp) });
  }
});

it('refuses headless consent while admitting a run that already has the required grant', () => {
  const def = { name: 'Headless test', supportsNativeToolAccess: true };
  const host = { locked: 'approval_prompt_unavailable' };
  expect(planRun({ def, policy, host })).toEqual({
    verdict: 'SETUP', reason: 'host_locked', keys: ['userMcp'], lock: 'approval_prompt_unavailable',
  });
  expect(planRun({ def, host, policy: { ...policy, nativeCapabilities: { userMcp: true } } })).toEqual({
    verdict: 'RUN', loadsOwn: true, bridged: false,
  });
});

it('plans OpenCode native locks only with the executor’s isolated config home', () => {
  const def = AGENT_DEFS.find(def => def.id === 'opencode')!;
  const policy = { nativeToolAccess: false, nativeCapabilities: { userMcp: false, fileWrite: false } };
  expect(planRun({ def, policy }).verdict).toBe('ASK');
  expect(planRun({ def, policy, host: { isolatedConfigHome: true } })).toEqual({ verdict: 'RUN', loadsOwn: false, bridged: true });
  expect(planRun({ def, policy, host: { isolatedConfigHome: true, isolationBlocked: true } }).verdict).toBe('ASK');
});

it('keeps signed-in native limits when the host locks the run', () => {
  const def = AGENT_DEFS.find(candidate => candidate.id === 'opencode')!;
  const policy = { nativeToolAccess: false, nativeCapabilities: { shell: false, fileWrite: false, web: false, userMcp: false } };
  const keys = ['enabled', 'shell', 'fileWrite', 'web', 'userMcp'];
  expect(planRun({ def, policy, host: { auth: 'ok' } })).toEqual({ verdict: 'ASK', keys });
  expect(planRun({ def, policy, host: { auth: 'ok', locked: 'hosted' } })).toEqual({
    verdict: 'SETUP', reason: 'host_locked', lock: 'hosted', keys,
  });
});
