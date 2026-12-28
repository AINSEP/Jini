import { expect, it } from 'vitest';
import { checkReadOnlyLaunch, planRun } from '../native-tool-policy.js';

const scopedRuntime = {
  name: 'Scoped runtime',
  supportsNativeToolAccess: true,
  mcpIsolation: { perRun: 'runtime@1.2.3@2026-12-01' },
  externalMcpInjection: 'test-bridge',
};

it('returns a launch policy that blocks native writes and keeps the scoped bridge', () => {
  const result = checkReadOnlyLaunch({ def: scopedRuntime });
  if (!result.supported) throw new Error('Expected the scoped runtime to support a read-only launch');
  expect(result.policy).toEqual({
    nativeToolAccess: false,
    permissionMode: 'restricted',
    cliParity: false,
    nativeCapabilities: {
      shell: false, fileWrite: false, subagents: false, workflows: false, userMcp: false, userSettings: false,
    },
  });
  expect(planRun({ def: scopedRuntime, policy: result.policy })).toEqual({
    verdict: 'RUN', loadsOwn: false, bridged: true,
  });
});

it('requires both a scoped bridge and policy enforcement', () => {
  expect(checkReadOnlyLaunch({ def: { ...scopedRuntime, externalMcpInjection: '' } })).toEqual({
    supported: false, reason: 'scoped_bridge_unavailable',
  });
  expect(checkReadOnlyLaunch({ def: { ...scopedRuntime, supportsNativeToolAccess: false } })).toMatchObject({
    supported: false, reason: 'launch_unavailable', plan: { verdict: 'ASK', keys: expect.arrayContaining(['enabled', 'shell', 'fileWrite']) },
  });
  expect(checkReadOnlyLaunch({ def: { ...scopedRuntime, fullCliAccessOnly: true } })).toEqual({
    supported: false, reason: 'full_cli_access_required',
  });
});

it('allows native policy in an isolated config home only when the host can stage it', () => {
  const def = {
    name: 'Isolated runtime', supportsIsolatedNativeToolAccess: true, mcpHttp: true,
  };
  expect(checkReadOnlyLaunch({ def, host: { isolatedConfigHome: true } }).supported).toBe(true);
  expect(checkReadOnlyLaunch({ def }).supported).toBe(false);
  expect(checkReadOnlyLaunch({ def, host: { isolatedConfigHome: true, isolationBlocked: true } }).supported).toBe(false);
});

it('surfaces unavailable setup and fails closed when personal isolation is blocked', () => {
  expect(checkReadOnlyLaunch({ def: scopedRuntime, host: { auth: 'missing' } })).toEqual({
    supported: false, reason: 'launch_unavailable', plan: { verdict: 'SETUP', reason: 'not_signed_in' },
  });
  expect(checkReadOnlyLaunch({ def: scopedRuntime, host: { isolationBlocked: true } })).toEqual({
    supported: false, reason: 'launch_unavailable', plan: { verdict: 'ASK', keys: ['userMcp'], why: 'isolation_blocked' },
  });
});
