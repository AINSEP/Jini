import { describe, expect, it, vi } from "vitest";
import { registerPublishContentPeerPushRoutes, respondWithPeerActionError } from "../publish-content/peer-transport.js";

describe("peer push registration", () => {
  it("preflights every push before resolving a credential", () => {
    const routes: { preflight: { check: () => unknown } }[] = [];
    const openPeer = vi.fn();
    registerPublishContentPeerPushRoutes({ mount: entry => { routes.push(entry); }, openPeer, plan: vi.fn(), confirm: vi.fn(), execute: vi.fn(), canPublishToLive: () => false, liveSiteRefusal: { status: 403, body: { code: "LIVE_REFUSED" } }, operation: "host/peer" });
    expect(routes).toHaveLength(3);
    for (const route of routes) expect(route.preflight.check()).toEqual({ status: 403, body: { code: "LIVE_REFUSED" } });
    expect(openPeer).not.toHaveBeenCalled();
  });

  it("reports one unknown incident using the registered template and a safe reply", () => {
    const incident = vi.fn<Parameters<typeof respondWithPeerActionError>[0]["incident"]>(() => ({ status: 500, body: { error: "unavailable", code: "INTERNAL_ERROR" } }));
    const json = vi.fn();
    respondWithPeerActionError({ err: new Error("private credential"), json, incident, operation: "host/peer", method: "POST", route: "/peers/:peerId/push/execute", discloseDetails: false });
    expect(incident).toHaveBeenCalledTimes(1);
    expect(incident.mock.calls[0]?.[1]).toMatchObject({ method: "POST", route: "/peers/:peerId/push/execute" });
    expect(json).toHaveBeenCalledWith({ error: "unavailable", code: "INTERNAL_ERROR" }, 500);
    expect(JSON.stringify(json.mock.calls)).not.toContain("private credential");
  });
});

it('mounts all push transports with fresh request dependencies and reports their failures', async () => {
  type Registrar = Parameters<typeof registerPublishContentPeerPushRoutes>[0];
  const execute = vi.fn(async () => ({ done: 'execute' }));
  const plan = vi.fn(async () => ({ done: 'plan' }));
  const confirm = vi.fn(async () => ({ done: 'confirm' }));
  const peer: Awaited<ReturnType<Registrar['openPeer']>> = {
    credential: { id: 'p', label: 'Live', baseUrl: 'https://live.example', apiKey: 'fixture', remoteWorkspaceId: 'remote' },
    httpClient: { send: async () => { throw new Error('unexpected HTTP'); } },
  };
  const openPeer = vi.fn(async () => peer);
  const responses: unknown[] = [];
  const json = vi.fn();
  const error = new Error('private transport failure');
  const incident = vi.fn<Parameters<typeof respondWithPeerActionError>[0]['incident']>(() => ({ status: 500, body: { error: 'unavailable', code: 'INTERNAL_ERROR' } }));
  const runs: Array<() => Promise<void>> = [];
  const mount: Registrar['mount'] = binding => {
    runs.push(async () => {
      expect(binding.preflight.check()).toBeUndefined();
      const deps = binding.requestDeps({ requireOverwriteSession: () => { throw new Error('no overwrite requested'); } });
      const parsed = binding.spec.parse({ params: { peerId: 'p' }, query: {}, body: { planId: 'plan', planHash: 'hash', bundleId: 'bundle', confirmationToken: 'token' } });
      if (!parsed.ok) throw new Error('push parser refused');
      responses.push(await binding.spec.handle({ input: parsed.value, deps, context: { id: 'owner' }, authorize: async () => {} }));
      binding.failure({ err: error, json, incident, discloseDetails: false, method: 'POST', route: binding.spec.path });
    });
  };
  registerPublishContentPeerPushRoutes({ mount, openPeer, plan, confirm, execute, canPublishToLive: () => true, liveSiteRefusal: { status: 403, body: {} }, operation: 'host/peer' });
  for (const run of runs) await run();
  expect(responses).toEqual(['plan', 'confirm', 'execute'].map(done => ({ ok: true, value: { done } })));
  expect(openPeer.mock.calls).toEqual([[{ peerId: 'p' }], [{ peerId: 'p' }], [{ peerId: 'p' }]]);
  expect(plan.mock.calls).toEqual([[{ peer, principalId: 'owner', scope: null, selectedEntityKeys: null, overwriteEntityKeys: null }]]);
  expect(confirm.mock.calls).toEqual([[{ peer, planId: 'plan', planHash: 'hash' }]]);
  expect(execute.mock.calls).toEqual([[{ peer, bundleId: 'bundle', confirmationToken: 'token' }]]);
  expect(json.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ error: 'unavailable', code: 'INTERNAL_ERROR' }, 500]));
  expect(incident.mock.calls.map(call => call[1].route)).toEqual([
    '/api/admin/v1/workspaces/:workspaceId/publish-content/peers/:peerId/push/plan',
    '/api/admin/v1/workspaces/:workspaceId/publish-content/peers/:peerId/push/confirm',
    '/api/admin/v1/workspaces/:workspaceId/publish-content/peers/:peerId/push/execute',
  ]);
});
