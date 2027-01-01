import { apiKeyMetadata, type ApiKeysPort, type SavedApiKey } from '@jini-ai/core/provider-keys';

/** The authenticated host transport returns decoded JSON and rejects unsuccessful requests. */
export interface ApiKeysTransport {
  request(input: { method: 'GET' | 'POST'; path: string; body?: unknown }): Promise<{
    keys?: readonly SavedApiKey[]; saved?: boolean; valid?: boolean; removed?: boolean;
  }>;
}

export function createApiKeysHttpAdapter({ request }: ApiKeysTransport): ApiKeysPort {
  async function send(action: keyof ApiKeysPort, body?: unknown) {
    try {
      const path = '/api/keys/' + action;
      return await request(action === 'list' ? { path, method: 'GET' } : { path, method: 'POST', body });
    } catch { throw new Error('Provider key operation failed'); }
  }
  async function save(action: 'add' | 'replace' | 'switchUse' | 'share', body: unknown) {
    if ((await send(action, body)).saved !== true) throw new Error('Provider key operation failed');
  }
  return {
    async list() {
      const { keys } = await send('list');
      if (!keys) throw new Error('Provider key operation failed');
      return keys.map(apiKeyMetadata);
    },
    add: ({ providerId, value }) => save('add', { providerId, value }),
    replace: ({ id, value }) => save('replace', { id, value }),
    switchUse: ({ id, use, enabled }) => save('switchUse', { id, use, enabled }),
    share: ({ id }) => save('share', { id }),
    check: async ({ id }) => (await send('check', { id })).valid === true,
    remove: async ({ id }) => (await send('remove', { id })).removed === true,
  };
}
