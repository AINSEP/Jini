import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatPaneRoutes, type ChatPaneOwnerIdFor, type ChatPaneRoutesDeps } from '../chat-pane-routes.js';
import { createDiskAttachmentStore } from '../disk-attachment-store.js';
import { fakeDaemonRouteHost } from './fakes/route-host.js';
import { serveRoutes } from './fakes/serve-routes.js';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const signedIn: ChatPaneRoutesDeps['requireAuth'] = () => ({ ok: true, caller: 'ada' });
const signedOut: ChatPaneRoutesDeps['requireAuth'] = () => ({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Sign in first.' } });

async function setup({ requireAuth, ownerIdFor = ({ caller }) => caller as string }: { readonly requireAuth: ChatPaneRoutesDeps['requireAuth']; readonly ownerIdFor?: ChatPaneOwnerIdFor }) {
  const root = await mkdtemp(resolve(tmpdir(), 'jini-chat-pane-routes-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const store = await createDiskAttachmentStore({ uploadDirectory: root });
  cleanups.push(() => store.dispose());
  const register = vi.spyOn(store, 'register');
  const listAgents = vi.fn(() => []);
  const rescanAgents = vi.fn(() => []);
  const lists = chatPaneRoutes({
    host: fakeDaemonRouteHost(),
    deps: { requireAuth, agents: { listAgents, rescanAgents }, health: { getVersion: () => '1.0.0' }, attachments: { store }, ownerIdFor },
  });
  const all = [...lists.routes, ...lists.rawBodyRoutes];
  return { lists, all, fetch: serveRoutes({ routes: all }), register, listAgents, rescanAgents, store };
}

function upload(headers: Record<string, string> = {}): Request {
  return new Request(`http://local/api/attachments?batch=${randomUUID()}&name=a.txt`, {
    method: 'POST', headers: { 'content-type': 'application/octet-stream', ...headers }, body: 'contents',
  });
}

describe('chatPaneRoutes', () => {
  it('refuses every route without auth', async () => {
    const { all, fetch, register, listAgents, rescanAgents } = await setup({ requireAuth: signedOut });
    expect(all.length).toBeGreaterThanOrEqual(5);
    for (const route of all) {
      expect(route.gates[0]).toBe('require-auth');
      const response = await fetch(new Request(`http://local${route.path}`, { method: route.method }));
      expect([route.method, route.path, response.status]).toEqual([route.method, route.path, 401]);
    }
    expect([register, listAgents, rescanAgents].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('takes the upload owner from the identified caller, never from a header', async () => {
    const { fetch, register } = await setup({ requireAuth: signedIn });
    const response = await fetch(upload({ 'x-owner-id': 'mallory' }));
    expect(response.status).toBe(201);
    expect(register.mock.calls[0]?.[0].input.ownerId).toBe('ada');
  });

  it('removes an unclaimed upload only for the authenticated owner', async () => {
    let caller = 'ada';
    const { fetch, register, store } = await setup({ requireAuth: () => ({ ok: true, caller }) });
    expect((await fetch(upload())).status).toBe(201);
    const pending = await store.listPendingForOwner({ ownerId: caller });
    const body = JSON.stringify({ batchId: register.mock.calls[0]![0].input.batchId, paths: [pending[0]!.ref] });
    const remove = () => fetch(new Request('http://local/api/attachments', {
      method: 'DELETE', headers: { 'content-type': 'application/json' }, body,
    }));
    caller = 'other';
    expect((await remove()).status).toBe(204);
    expect(await store.listPendingForOwner({ ownerId: 'ada' })).toEqual(pending);
    caller = 'ada';
    expect((await remove()).status).toBe(204);
    expect(await store.listPendingForOwner({ ownerId: 'ada' })).toEqual([]);
  });

  it('refuses an upload whose owner is empty or cannot be worked out', async () => {
    for (const ownerIdFor of [() => '', () => { throw new Error('no session'); }]) {
      const { fetch, register } = await setup({ requireAuth: signedIn, ownerIdFor });
      const response = await fetch(upload());
      expect(response.status).toBe(500);
      expect(register).not.toHaveBeenCalled();
    }
  });

  it('mounts nothing for a part given as false', () => {
    const lists = chatPaneRoutes({ host: fakeDaemonRouteHost(), deps: { requireAuth: signedIn, agents: false, health: false, attachments: false } });
    expect(lists).toEqual({ routes: [], rawBodyRoutes: [] });
  });
});
