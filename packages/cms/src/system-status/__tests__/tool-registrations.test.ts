import { describe, expect, it, vi } from 'vitest';
import type { ToolExecutionContext } from '@jini-ai/core';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { buildSystemStatusRegistrations, type SystemStatusToolDeps } from '../tool-registrations.js';

const ctx: ToolExecutionContext = {
  executionId: 'execution', run: { id: 'run' }, principal: { id: 'operator' },
  input: {}, signal: new AbortController().signal,
};
const ownerHash = 'private-owner-hash';
const defaultPassword = 'private-starter-password';

function setup({ allowRead = true }: { allowRead?: boolean } = {}) {
  const readiness = { ok: false, modules: [{ name: 'database', lifecycle: { status: 'failed' } }] };
  const providers = [{ providerId: 'otel', exportEnabled: false }];
  const authorize = vi.fn<SystemStatusToolDeps['authorize']>(async ({ permission }) => ({
    allowed: allowRead && permission === 'system.read', reason: 'test grant',
  }));
  const deps: SystemStatusToolDeps = {
    workspaceId: 'workspace', authorize,
    deployment: {
      workspaceId: 'workspace', identityReady: Promise.resolve(), ownerPrincipalId: Promise.resolve('owner'),
      defaultOwnerPassword: defaultPassword,
      userRepo: { findByPrincipalId: vi.fn(async () => ({ passwordHash: ownerHash })) },
      passwordHasher: { verify: vi.fn(async () => true) },
      buildSnapshot: ({ defaultOwnerPasswordUnsafe }) => ({
        mode: 'local', productionReadinessGate: { applicable: false, passed: false },
        defaultOwnerPasswordUnsafe, daemonKnownFailed: false, dbPath: '/db', uploadsDir: '/uploads',
        envVars: [{ name: 'SITE_KEY', set: true }],
      }),
    },
    getReadinessSnapshot: vi.fn(() => readiness),
    observabilityStatus: {
      workspaceId: 'workspace', authorize, observability: createNoopObservabilityPort({}), serviceName: 'host',
      observabilityEnabled: () => true, telemetryStatus: vi.fn(() => providers),
      sendTelemetryTest: vi.fn(async () => { throw new Error('a read must not send telemetry'); }),
    },
  };
  const registrations = buildSystemStatusRegistrations(deps);
  const call = (id: string) => {
    const registration = registrations.find(({ descriptor }) => descriptor.id === id)!;
    expect(registration.descriptor.readOnly).toBe(true);
    return registration.handler(ctx);
  };
  return { deps, call, readiness, providers };
}

describe('system status tools', () => {
  it('reports the default password warning without revealing the password or hash', async () => {
    const { deps, call } = setup();
    const result = await call('system_get_deployment_overview');
    expect(deps.deployment.passwordHasher.verify).toHaveBeenCalledWith({ hash: ownerHash, password: defaultPassword });
    expect(result).toMatchObject({ defaultOwnerPasswordUnsafe: true, envVars: [{ name: 'SITE_KEY', set: true }] });
    expect(JSON.stringify(result)).not.toContain(ownerHash);
    expect(JSON.stringify(result)).not.toContain(defaultPassword);
  });

  it('includes the boot module snapshot when a critical module failed', async () => {
    const { call, readiness } = setup();
    expect(await call('system_get_module_status')).toEqual(readiness);
  });

  it('reports export status and checks access to the test button without sending telemetry', async () => {
    const { call, deps, providers } = setup();
    expect(await call('system_get_observability_status')).toEqual({
      enabled: true, serviceName: 'host', providers, canSendTestError: false,
    });
    expect(deps.observabilityStatus.sendTelemetryTest).not.toHaveBeenCalled();
  });

  it.each([
    ['system_get_deployment_overview', 'deployment-status'],
    ['system_get_module_status', 'boot-module'],
    ['system_get_observability_status', 'observability'],
  ])('%s refuses when the caller lacks the route permission', async (id, entityType) => {
    const { deps, call } = setup({ allowRead: false });
    await expect(call(id)).rejects.toThrow(/^SYSTEM_STATUS_FORBIDDEN:/);
    expect(deps.authorize).toHaveBeenCalledExactlyOnceWith({
      principalId: 'operator', workspaceId: 'workspace', permission: 'system.read', entityType,
    });
    expect(deps.deployment.userRepo.findByPrincipalId).not.toHaveBeenCalled();
    expect(deps.getReadinessSnapshot).not.toHaveBeenCalled();
    expect(deps.observabilityStatus.telemetryStatus).not.toHaveBeenCalled();
  });
});
