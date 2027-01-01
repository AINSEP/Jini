import { expect, it, vi } from 'vitest';
import { createMcpClientAccess } from '../client-access.js';

function fixture() {
  const access = createMcpClientAccess({
    isOwner: (actor: string) => actor === 'owner',
    clientContext: grant => grant.id,
    scopeForTool: name => name,
  });
  const call = vi.fn(() => ({ content: [] }));
  const handler = access.handler({
    providerTools: ['read', 'write'].map(id => ({ id, inputSchema: { type: 'object' } })), call,
  }, { resolveContext: request => request.headers.get('authorization') ?? new Response(null, { status: 401 }) });
  function invoke(key: string, name?: string) {
    return handler(new Request('https://example.org/mcp', {
      method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list', params: { name, arguments: {} } }),
    }));
  }
  return { access, invoke, call };
}

it('isolates clients, filters discovery and dispatch, and revokes before the next call', async () => {
  const { access, invoke, call } = fixture();
  const actor = 'owner';
  const a = await access.create({ actor, label: 'a', scopes: ['read'] });
  const b = await access.create({ actor, label: 'b', scopes: ['write'] });
  expect(await access.list({ actor })).toEqual([a.grant, b.grant]);
  const list = await (await invoke(a.key)).text();
  expect(list).toContain('read');
  expect(list).not.toContain('write');
  await invoke(a.key, 'write');
  expect(call).not.toHaveBeenCalled();
  await invoke(a.key, 'read');
  expect(call).toHaveBeenCalledWith(expect.anything(), { context: a.grant.id });
  await access.revoke({ actor, id: a.grant.id });
  expect((await invoke(a.key, 'read')).status).toBe(401);
  for (const key of [b.key, 'owner', 'sandbox']) await invoke(key, 'write');
  expect(call).toHaveBeenCalledTimes(4);
});

it('checks the owner for every management operation', async () => {
  const { access } = fixture();
  const actor = 'guest';
  await expect(access.create({ actor, label: 'guest', scopes: [] })).rejects.toThrow('owner only');
  await expect(access.list({ actor })).rejects.toThrow('owner only');
  await expect(access.revoke({ actor, id: 'a' })).rejects.toThrow('owner only');
});
