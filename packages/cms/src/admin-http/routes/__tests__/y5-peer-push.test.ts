import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { PublishContentPeerTransportError } from '../../../publish/content/peer-transport-error.js';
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

it.each([true, false])('reports typed push failures once per route when a reporter is supplied (%s)', (withReporter) => {
  const ids = ['ERR-1111-1111-1111-0001', 'ERR-1111-1111-1111-0002', 'ERR-1111-1111-1111-0003'];
  const { reporter, reports } = createRecordingReporter({ ids, iso: '2026-01-01T00:00:00.000Z' });
  type Mounted = Parameters<Parameters<typeof registerPublishContentPeerPushRoutes>[0]['mount']>[0];
  const routes: (Pick<Mounted, 'failure'> & { spec: { path: string } })[] = [];
  registerPublishContentPeerPushRoutes({
    mount: entry => { routes.push(entry); }, openPeer: vi.fn(), plan: vi.fn(), confirm: vi.fn(), execute: vi.fn(),
    canPublishToLive: () => true, liveSiteRefusal: { status: 403, body: { code: 'LIVE_REFUSED' } }, operation: 'host/peer',
  }, withReporter ? { reporter } : {});
  const err = new PublishContentPeerTransportError({ code: 'PEER_UNREACHABLE', message: 'private address', redact: ({ text }) => ({ text }) });
  const incident = vi.fn();
  expect(routes).toHaveLength(3);
  routes.forEach(({ spec, failure }, index) => {
    const json = vi.fn();
    failure({ err, json, incident, method: 'POST', route: spec.path, discloseDetails: false });
    const message = 'Could not reach the publishing destination. Check that it is online and reachable.';
    expect(json.mock.calls).toEqual([[{ error: withReporter ? `${message} (error ${ids[index]})` : message, code: 'PEER_UNREACHABLE' }, 502]]);
  });
  expect(incident).not.toHaveBeenCalled();
  expect(reports).toHaveLength(withReporter ? 3 : 0);
});
