import { ToolInputError, type ToolExecutionContext } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { buildDeploymentsRegistrations, contributeDeploymentsTools, pickExportSiteOptions, type DeploymentsToolDeps } from '../tool-registrations.js';
import { createExportRunner, type StartExportRunOptions } from '../export-run.js';

function fixture() {
  const runner = createExportRunner({ describeError: ({ error }) => String(error) });
  let file = { contents: 'FROM scratch\n', etag: '"original"', exists: true };
  const requireToolPermission = vi.fn<DeploymentsToolDeps['requireToolPermission']>().mockResolvedValue(undefined);
  const writeDockerfileSourceWithIfMatch = vi.fn<DeploymentsToolDeps['writeDockerfileSourceWithIfMatch']>(({ contents, ifMatch }) => {
    if (ifMatch !== file.etag) return { ok: false, reason: 'conflict', current: file };
    file = { contents, etag: '"updated"', exists: true };
    return { ok: true, snapshot: file };
  });
  const exportSiteBound = vi.fn<DeploymentsToolDeps['exportSiteBound']>(async () => ({
    routes: { succeeded: ['/'], failed: [{ path: '/pricing', kind: 'page', reason: 'render error' }] },
    assets: { succeeded: ['theme.css'], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
  }));
  const deps: DeploymentsToolDeps = { ...runner, requireToolPermission, exportSiteBound,
    readDockerfileSource: () => file, writeDockerfileSourceWithIfMatch, workspaceId: 'workspace-7',
    authorize: async () => ({ allowed: true, reason: 'allowed' }), clock: { nowMs: () => 0 }, exportOutputRootDir: '/not-used' };
  const tool = (id: string) => {
    const registration = buildDeploymentsRegistrations(deps).find(item => item.descriptor.id === id);
    if (!registration) throw new Error(`Missing deployment registration: ${id}`);
    return registration.handler;
  };
  const ctx = (input: unknown, signal = new AbortController().signal): ToolExecutionContext =>
    ({ executionId: 'req-7', principal: { id: 'operator' }, run: { id: 'run' }, input, signal });
  return { deps, tool, ctx, requireToolPermission, exportSiteBound, writeDockerfileSourceWithIfMatch };
}

it('reports idle export status and runs diagnosis without changing that status', async () => {
  const f = fixture();
  const status = f.tool('deployment_get_export_status');
  const idle = { status: 'idle', outputDir: null, startedAtIso: null, finishedAtIso: null };
  expect(await status(f.ctx({}))).toEqual(idle);
  expect(await f.tool('deployment_diagnose_static_export')(f.ctx({}))).toMatchObject({
    ok: false, counts: { routesSucceeded: 1, routesFailed: 1, assetsSucceeded: 1, assetsFailed: 0 },
    failedRoutes: [{ path: '/pricing', kind: 'page', reason: 'render error' }],
  });
  expect(await status(f.ctx({}))).toEqual(idle);
  expect(f.requireToolPermission.mock.calls).toEqual(Array.from({ length: 3 }, () => [
    { authorize: expect.any(Function), workspaceId: 'workspace-7', principalId: 'operator', permission: 'system.read' }, { entityType: 'site-export' },
  ]));
  expect(f.exportSiteBound).toHaveBeenCalledExactlyOnceWith({ outputDir: expect.stringMatching(/static-export-diagnostics-/), clean: false });
});

it('a stale Dockerfile write returns current bytes and a fresh etag, which can be used to retry', async () => {
  const f = fixture();
  const read = f.tool('deployment_get_dockerfile');
  const write = f.tool('deployment_set_dockerfile');
  const before = { contents: 'FROM scratch\n', etag: '"original"', exists: true };
  const replacement = { contents: 'FROM alpine\n', etag: '"updated"', exists: true };
  expect(await read(f.ctx({}))).toEqual(before);
  await expect(write(f.ctx({ contents: replacement.contents, ifMatch: 'stale' }))).rejects.toMatchObject({
    constructor: ToolInputError,
    message: expect.stringMatching(/current etag is now '"original"'.*\n\nFROM scratch\n\n\nReconcile/),
  });
  expect(await read(f.ctx({}))).toEqual(before);
  expect(await write(f.ctx({ contents: replacement.contents, ifMatch: '"original"' }))).toEqual(replacement);
  expect(await read(f.ctx({}))).toEqual(replacement);
  expect(f.writeDockerfileSourceWithIfMatch.mock.calls).toEqual([
    [{ contents: 'FROM alpine\n', ifMatch: 'stale' }], [{ contents: 'FROM alpine\n', ifMatch: '"original"' }],
  ]);
  expect(f.requireToolPermission.mock.calls).toEqual(['system.read', 'system.write', 'system.read', 'system.write', 'system.read'].map(permission => [
    { authorize: expect.any(Function), workspaceId: 'workspace-7', principalId: 'operator', permission }, { entityType: 'dockerfile-source' },
  ]));
});

it('an aborted Dockerfile request never writes even with a current etag', async () => {
  const f = fixture();
  const cause = new Error('caller disconnected');
  const input = { contents: 'FROM alpine\n', ifMatch: '"original"' };
  await expect(f.tool('deployment_set_dockerfile')(f.ctx(input, AbortSignal.abort(cause)))).rejects.toBe(cause);
  expect(f.writeDockerfileSourceWithIfMatch).not.toHaveBeenCalled();
});

it('omits unset export options and exposes independently classified deployment tools', () => {
  expect(pickExportSiteOptions({ outputDir: '/export', clean: undefined, basePath: undefined })).toEqual({ outputDir: '/export' });
  expect(pickExportSiteOptions({ outputDir: '/export', clean: false, basePath: '' })).toEqual({ outputDir: '/export', clean: false, basePath: '' });
  const contribution = contributeDeploymentsTools();
  expect(contribution.domain).toBe('deployments');
  expect(Object.fromEntries(contribution.risk)).toEqual({
    deployment_trigger_export: 'mutates-durable-state', deployment_get_export_status: 'none', deployment_diagnose_static_export: 'none',
    deployment_get_dockerfile: 'none', deployment_set_dockerfile: 'mutates-durable-state',
  });
});

it.each([{ input: null }, { input: [] }, { input: 12 }])('an invalid export request $input is refused before permission checks or startup', async ({ input }) => {
  const f = fixture();
  await expect(f.tool('deployment_trigger_export')(f.ctx(input))).rejects.toMatchObject({ constructor: ToolInputError, message: 'input must be an object' });
  expect(f.requireToolPermission).not.toHaveBeenCalled();
  expect(f.exportSiteBound).not.toHaveBeenCalled();
});

it('an omitted export request defaults to a non-clean run without absent options', async () => {
  const f = fixture();
  const snapshot = { status: 'running' as const, startedAtIso: 'now', finishedAtIso: null, outputDir: '/export' };
  const startExportRunCalls = vi.fn<(required: object, optional?: StartExportRunOptions) => void>();
  const startExportRun: DeploymentsToolDeps['startExportRun'] = (required, optional) => {
    startExportRunCalls(required, optional);
    return snapshot;
  };
  const deps: DeploymentsToolDeps = { ...f.deps, startExportRun };
  const tool = buildDeploymentsRegistrations(deps).find(item => item.descriptor.id === 'deployment_trigger_export');
  if (!tool) throw new Error('export tool is not registered');
  expect(await tool.handler(f.ctx(undefined))).toEqual(snapshot);
  expect(startExportRunCalls).toHaveBeenCalledExactlyOnceWith({ routeDeps: deps, runExportSite: expect.any(Function), clean: false }, {});
});

it('a conflict after the Dockerfile was deleted describes the missing file without inventing contents', async () => {
  const f = fixture();
  f.writeDockerfileSourceWithIfMatch.mockReturnValueOnce({ ok: false, reason: 'conflict', current: { exists: false, contents: null, etag: '"missing"' } });
  const attempt = f.tool('deployment_set_dockerfile')(f.ctx({ contents: 'FROM alpine', ifMatch: '"original"' }));
  await expect(attempt).rejects.toBeInstanceOf(ToolInputError);
  await expect(attempt).rejects.toHaveProperty('message', 'deployment_set_dockerfile: refused — the Dockerfile changed on the server since your \'ifMatch\' (\'"original"\') was read; its current etag is now \'"missing"\'. ' +
    "The file's CURRENT contents (as of right now, echoed here so you don't have to call deployment_get_dockerfile again just to see them) are:\n\n(the file does not exist)\n\n" +
    'Reconcile your intended change against these current contents, then retry deployment_set_dockerfile with contents built on top of them and ifMatch set to \'"missing"\'. If you want to confirm nothing has changed a second time before retrying, call deployment_get_dockerfile again first. This will not resolve on retry with the same ifMatch.');
});

it.each(['tracker-only', 'id-only', 'both'])('passes export event attribution only with both required ports (%s)', async mode => {
  const f = fixture();
  const tracker: NonNullable<DeploymentsToolDeps['tracker']> = {
    capture: vi.fn(), error: vi.fn(), metric: vi.fn(),
    trace: async ({ run }) => run({ setOutcome: () => {} }),
  };
  const newId = vi.fn(() => 'operation-42');
  const startExportRun = vi.fn<DeploymentsToolDeps['startExportRun']>(() => ({
    status: 'running', startedAtIso: 'now', finishedAtIso: null, outputDir: '/export',
  }));
  const deps: DeploymentsToolDeps = { ...f.deps, startExportRun,
    ...(mode !== 'id-only' ? { tracker } : {}), ...(mode !== 'tracker-only' ? { idGen: { newId } } : {}),
  };
  const tool = buildDeploymentsRegistrations(deps).find(item => item.descriptor.id === 'deployment_trigger_export')!;
  expect(await tool.handler(f.ctx({ clean: true, basePath: '/preview' }))).toEqual({
    status: 'running', startedAtIso: 'now', finishedAtIso: null, outputDir: '/export',
  });
  expect(startExportRun.mock.calls).toEqual([[
    { routeDeps: deps, runExportSite: expect.any(Function), clean: true },
    mode === 'both' ? { basePath: '/preview', productEvent: { tracker, userId: 'operator', operationId: 'operation-42', source: 'assistant' } } : { basePath: '/preview' },
  ]]);
  expect(newId.mock.calls).toEqual(mode === 'both' ? [[]] : []);
});
