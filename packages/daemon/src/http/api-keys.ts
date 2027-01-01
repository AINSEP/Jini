import { ProviderKeyError, providerKeyResult } from '@jini-ai/core/errors/catalog';
import { defineJsonRoute, ok, err } from '@jini-ai/core/contracts/server';
import { apiKeyMetadata, type ApiKeysPort } from '@jini-ai/core/provider-keys';
import { createApiError } from '@jini-ai/protocol';
import type { DaemonRouteHost } from './route-host.js';
import { gatedJsonRoute, type DaemonRoute } from './route-table.js';

type Body = Record<string, unknown>;
function field(value: unknown) {
  if (typeof value !== 'string' || !value) throw new Error('Invalid field');
  return value;
}

const actions = {
  list: async (port: ApiKeysPort) => ({ keys: (await port.list()).map(apiKeyMetadata) }),
  add: async (port: ApiKeysPort, input: Body) => {
    await port.add({ providerId: field(input.providerId), value: field(input.value) });
    return { saved: true };
  },
  share: async (port: ApiKeysPort, input: Body) => {
    if (!port.share) throw new Error('Unavailable');
    await port.share({ id: field(input.id) });
    return { saved: true };
  },
  replace: async (port: ApiKeysPort, input: Body) => {
    await port.replace({ id: field(input.id), value: field(input.value) });
    return { saved: true };
  },
  switchUse: async (port: ApiKeysPort, input: Body) => {
    if (typeof input.enabled !== 'boolean') throw new Error('Invalid switch');
    await port.switchUse({ id: field(input.id), use: field(input.use), enabled: input.enabled });
    return { saved: true };
  },
  check: async (port: ApiKeysPort, input: Body) => ({ valid: await port.check({ id: field(input.id) }) === true }),
  remove: async (port: ApiKeysPort, input: Body) => ({ removed: await port.remove({ id: field(input.id) }) === true }),
} satisfies Record<keyof ApiKeysPort, unknown>;

/** Resolve the authorized app and owner from the session on every request. */
export function apiKeyRoutes({ host, authorize }: {
  host: DaemonRouteHost;
  authorize(request: Request): Promise<ApiKeysPort>;
}): DaemonRoute[] {
  return Object.entries(actions).map(([name, run]) => {
    const spec = defineJsonRoute<Body, unknown, undefined, ApiKeysPort | null>({
      method: name === 'list' ? 'get' : 'post', path: '/api/keys/' + name,
      parse: ({ body }) => ok({ value: (body ?? {}) as Body }),
      async handle({ input, context }) {
        if (!context) return err({ error: createApiError({ code: 'UNAUTHENTICATED', message: 'Unauthorized' }) });
        const result = await providerKeyResult<unknown>(() => run(context, input));
        return result.ok ? ok({ value: result.value })
          : err({ error: createApiError({ code: 'BAD_REQUEST', message: new ProviderKeyError().message }) });
      },
    }, { requireSameOrigin: true, ports: {
      async authenticate({ request }) {
        const result = await providerKeyResult(() => authorize(request));
        return result.ok ? result.value : null;
      },
    } });
    return gatedJsonRoute({ spec, deps: undefined, host });
  });
}
