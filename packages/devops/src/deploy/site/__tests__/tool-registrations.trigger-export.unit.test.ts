import assert from 'node:assert/strict';
import { expect, test, vi } from 'vitest';
import { ToolInputError, type ToolExecutionContext } from '@jini-ai/core';
import { buildDeploymentsRegistrations, type DeploymentsToolDeps } from '../tool-registrations.js';
import { createExportRunner } from '../export-run.js';
import { publishFixture } from '../static-publish/__tests__/publish.fixture.js';

function triggerFixture(_required: Record<string, never>) {
  const runner = createExportRunner({ describeError: ({ error }) => String(error) });
  const running = { status: 'running' as const, startedAtIso: '2026-11-25T00:00:00Z', finishedAtIso: null, outputDir: '/export/run' };
  const startExportRun = vi.fn<DeploymentsToolDeps['startExportRun']>(() => running);
  const requireToolPermission = vi.fn<DeploymentsToolDeps['requireToolPermission']>().mockResolvedValue(undefined);
  const assertExportNotRunning = vi.fn<DeploymentsToolDeps['assertExportNotRunning']>();
  function unexpected(): never { throw new Error('Unexpected file or export access'); }
  const deps: DeploymentsToolDeps = { ...runner, startExportRun, requireToolPermission, assertExportNotRunning,
    workspaceId: 'workspace-7', clock: { nowMs: () => 0 }, exportOutputRootDir: '/export', authorize: async () => ({ allowed: true, reason: 'allowed' }),
    exportSiteBound: unexpected, readDockerfileSource: unexpected, writeDockerfileSourceWithIfMatch: unexpected };
  const context = ({ input }: { input: unknown }): ToolExecutionContext => ({ executionId: 'exec', principal: { id: 'operator' }, run: { id: 'run' }, input, signal: new AbortController().signal });
  const trigger = ({ ports = deps }: { ports?: DeploymentsToolDeps }) => {
    const registration = buildDeploymentsRegistrations(ports).find(item => item.descriptor.id === 'deployment_trigger_export');
    if (!registration) throw new Error('Missing export trigger');
    return registration.handler;
  };
  return { deps, running, context, trigger, startExportRun, requireToolPermission, assertExportNotRunning };
}

test('export receives only declared options from the engine call', async () => {
  const seen: unknown[] = [];
  const deps = { workspaceId: 'ws', clock: { nowMs: () => 0 }, exportOutputRootDir: '/out',
    authorize: async () => ({ allowed: true }), requireToolPermission: async () => {},
    exportSiteBound: async (options: unknown) => { seen.push(options); return { routes: { succeeded: [], failed: [] }, assets: { succeeded: [], failed: [] } }; },
    assertExportNotRunning: () => {},
    startExportRun: async ({ routeDeps, runExportSite, clean }: { routeDeps: DeploymentsToolDeps; runExportSite: (options: unknown) => Promise<unknown>; clean: boolean }, { basePath }: { basePath?: string }) => runExportSite({ routeDeps, outputDir: '/out/run', clean, basePath }),
  } as unknown as DeploymentsToolDeps;
  const tool = buildDeploymentsRegistrations(deps).find(item => item.descriptor.id === 'deployment_trigger_export')!;
  const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' },
    input: { clean: true, basePath: '/base' }, signal: new AbortController().signal };
  await tool.handler(ctx);
  assert.deepEqual(seen, [{ outputDir: '/out/run', clean: true, basePath: '/base' }]);
});

test.each([null, [], 'invalid', 42])('export refuses non-object input %j before authorization or enqueue', async input => {
  const f = triggerFixture({});
  await expect(f.trigger({})(f.context({ input }))).rejects.toMatchObject({ constructor: ToolInputError, message: 'input must be an object' });
  expect(f.requireToolPermission).not.toHaveBeenCalled();
  expect(f.startExportRun).not.toHaveBeenCalled();
});

test.each([undefined, {}, { clean: false }])('export defaults to a non-clean run and omits absent options for %j', async input => {
  const f = triggerFixture({});
  expect(await f.trigger({})(f.context({ input }))).toEqual(f.running);
  expect(f.startExportRun).toHaveBeenCalledExactlyOnceWith({ routeDeps: f.deps, runExportSite: expect.any(Function), clean: false }, {});
  expect(f.requireToolPermission).toHaveBeenCalledExactlyOnceWith({ authorize: expect.any(Function), workspaceId: 'workspace-7', principalId: 'operator', permission: 'system.export' }, { entityType: 'site-export' });
  expect(f.assertExportNotRunning).toHaveBeenCalledExactlyOnceWith({});
});

test('export binds product attribution only when both tracker and id generator are present', async () => {
  for (const mode of ['tracker', 'ids', 'both'] as const) {
    const f = triggerFixture({});
    const tracker = publishFixture().tracker;
    const newId = vi.fn(() => 'operation-9');
    const deps = { ...f.deps, ...(mode !== 'ids' ? { tracker } : {}), ...(mode !== 'tracker' ? { idGen: { newId } } : {}) };
    expect(await f.trigger({ ports: deps })(f.context({ input: { clean: true, basePath: '/docs' } }))).toEqual(f.running);
    expect(f.startExportRun).toHaveBeenCalledExactlyOnceWith({ routeDeps: deps, runExportSite: expect.any(Function), clean: true }, {
      basePath: '/docs', ...(mode === 'both' ? { productEvent: { tracker, userId: 'operator', operationId: 'operation-9', source: 'assistant' } } : {}),
    });
    expect(newId).toHaveBeenCalledTimes(mode === 'both' ? 1 : 0);
  }
});
