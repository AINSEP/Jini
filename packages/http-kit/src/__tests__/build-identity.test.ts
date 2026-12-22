import express from 'express';
import { describe, expect, it } from 'vitest';
import { mountJsonRoute } from '../adapter.js';
import { buildIdentityRoute, defineBuildIdentityRoute } from '../build-identity.js';
import { listen } from './route-test-host.js';

describe('build identity route', () => {
  it('serves the host identity uncached through an Express mount', async () => {
    const app = express();
    mountJsonRoute({ app, spec: defineBuildIdentityRoute({ path: '/build' }), deps: { getBuildIdentity: async () => 'abc123' } });
    const response = await fetch(`${await listen({ app })}/build`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ buildIdentity: 'abc123' });
  });

  it('gives a raw host the same uncached answer, re-read on every request', async () => {
    let identity = 'one';
    const route = buildIdentityRoute({ deps: { getBuildIdentity: () => identity } });
    expect([route.method, route.path]).toEqual(['GET', '/build-identity']);
    const ask = () => route.handler({ request: new Request('http://host/build-identity'), params: {} });
    const first = (await ask()) as Response;
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(await first.json()).toEqual({ buildIdentity: 'one' });
    identity = 'two';
    expect(await ((await ask()) as Response).json()).toEqual({ buildIdentity: 'two' });
  });
});
