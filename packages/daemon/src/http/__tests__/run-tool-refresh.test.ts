import { expect, it, vi } from 'vitest';
import { createNodeCredentialCrypto, createRunScopedCredentials } from '../../run-credentials.js';
import { describeRoutes } from '../route-table.js';
import { runToolRefreshRoutes } from '../run-tool-refresh.js';
import { serveRoutes } from './fakes/serve-routes.js';

function setup() {
  const live = new Map([['run-a', 'user'], ['run-b', 'user'], ['run-c', 'other-user']]);
  const credentials = createRunScopedCredentials({ principalOfLiveRun: ({ runId }) => live.get(runId), crypto: createNodeCredentialCrypto({}) });
  const tools = new Map([['run-a', ['mcp__a__read']], ['run-b', ['mcp__b__read']], ['run-c', ['mcp__c__read']]]);
  const federatedToolIds = vi.fn(({ runId }: { runId: string }) => tools.get(runId));
  const fetch = serveRoutes({ routes: runToolRefreshRoutes({ runScopedCallers: credentials, federatedToolIds }) });
  const read = async (authorization?: string, query = '', headers = new Headers()) => {
    if (authorization) headers.set('authorization', authorization);
    const response = await fetch(new Request(`http://local/api/run-tools/federated${query}`, { headers }));
    return { status: response.status, body: await response.json() as unknown, cacheControl: response.headers.get('cache-control') };
  };
  return { read, live, tools, federatedToolIds, token: credentials.mint({ runId: 'run-a' }), otherToken: credentials.mint({ runId: 'run-c' }) };
}

it('is one GET route', () => {
  const routes = runToolRefreshRoutes({ runScopedCallers: { resolveCaller: () => undefined }, federatedToolIds: () => [] });
  expect(describeRoutes({ routes })).toEqual([{ method: 'GET', path: '/api/run-tools/federated', gates: ['require-auth'] }]);
});

it('answers only for the run of the presented credential, whatever the request names', async () => {
  const { read, token, otherToken, federatedToolIds } = setup();
  expect(await read(`Bearer ${token}`, '?runId=run-b')).toEqual({
    status: 200, body: { toolIds: ['mcp__a__read'] }, cacheControl: 'no-store',
  });
  expect(await read(`Bearer ${otherToken}`, '?runId=run-a&principalId=user', new Headers({ 'x-principal-id': 'user' }))).toEqual({
    status: 200, body: { toolIds: ['mcp__c__read'] }, cacheControl: 'no-store',
  });
  expect(federatedToolIds.mock.calls).toEqual([
    [{ runId: 'run-a', principalId: 'user' }],
    [{ runId: 'run-c', principalId: 'other-user' }],
  ]);
});

it('refuses a missing, foreign or ended-run credential without reading any tool list', async () => {
  const { read, token, live, federatedToolIds } = setup();
  for (const authorization of [undefined, 'Bearer proxy-boot-token']) expect((await read(authorization)).status).toBe(401);
  live.delete('run-a');
  expect(await read(`Bearer ${token}`)).toMatchObject({ status: 401, cacheControl: 'no-store' });
  expect(federatedToolIds).not.toHaveBeenCalled();
});

it('answers 404 for a run without a tool view', async () => {
  const { read, token, tools } = setup();
  tools.delete('run-a');
  expect(await read(`Bearer ${token}`)).toMatchObject({ status: 404, cacheControl: 'no-store' });
});
