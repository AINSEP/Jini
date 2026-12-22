import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { expect, it } from 'vitest';
import { callPeer } from '../../../../publish/content/peer-http.js';
import { MediaDiskSpaceError } from '../../../../media/types.js';
import { PublishContentPeerTransportError } from '../../../../publish/content/peer-transport-error.js';
import { knownPeerActionRefusal } from '../peer-transport.js';

it('keeps typed peer transport codes and leaves unknown failures to the incident writer', () => {
  const err = new PublishContentPeerTransportError({ code: 'EGRESS_REFUSED', message: 'destination refused', redact: ({ text }) => ({ text }) });
  // A 502 peer failure answers fixed copy and the reporter's incident id, recorded exactly once.
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
  expect(knownPeerActionRefusal({ err }, { reporter })).toEqual({ status: 502, body: { error: 'The destination address is blocked. Check the publishing host’s outbound address policy. (error ERR-1111-1111-1111-0001)', code: 'EGRESS_REFUSED' } });
  expect(reports).toHaveLength(1);
  expect(knownPeerActionRefusal({ err: new Error('private detail') })).toBeUndefined();
});

it('refuses overwrite selection before the deferred peer secret read', async () => {
  const { peerPushPlanRoute } = await import('../peer-transport.js');
  let opened = false;
  await expect(peerPushPlanRoute.handle({ input: { peerId: 'peer', body: { overwriteEntityKeys: ['post:p'] } }, context: { id: 'owner' }, authorize: async () => {}, deps: {
    requireOverwriteSession: () => { throw new Error('session required'); },
    openPeer: async () => { opened = true; throw new Error('opened secret'); }, plan: async () => ({}),
  } })).rejects.toThrow('session required');
  expect(opened).toBe(false);
});

it.each([
  ['PEER_CANNOT_OVERWRITE', 'The destination runs an older version that cannot overwrite content. Update it before publishing again.'],
  ['PEER_UNREACHABLE', 'Could not reach the publishing destination. Check that it is online and reachable.'],
  ['PEER_RESPONSE_INVALID', 'The publishing destination returned an invalid response. Check that the destination is a compatible site.'],
] as const)('returns fixed recovery copy for %s', (code, error) => {
  const err = new PublishContentPeerTransportError({ code, message: 'private.example returned private data', redact: ({ text }) => ({ text }) });
  expect(knownPeerActionRefusal({ err })).toEqual({ status: 502, body: { code, error } });
});

it('uses the host’s egress hint in the peer refusal', () => {
  const err = new PublishContentPeerTransportError({ code: 'EGRESS_REFUSED', message: 'private.example refused', redact: ({ text }) => ({ text }) });
  expect(knownPeerActionRefusal({ err }, { egressHint: 'Check PUBLISH_ALLOWED_HOSTS.' })).toEqual({
    status: 502, body: { error: 'The destination address is blocked. Check PUBLISH_ALLOWED_HOSTS.', code: 'EGRESS_REFUSED' },
  });
});

/** What the publish screen shows when the destination answers `body`. */
async function shownForPeerAnswer(status: number, body: string, path = '/route') {
  const err: unknown = await callPeer({ deps: {
    httpClient: { send: async () => ({ status, headers: {}, bodyText: body }) },
    credential: { id: 'peer', label: 'Live', baseUrl: 'https://live.example', remoteWorkspaceId: 'remote', apiKey: ['fixture', 'key'].join('-') },
    host: { productName: 'Example', redact: ({ text }) => ({ text }), asEgressRefusal: () => undefined, devHostsSetting: 'HOSTS', history: { kind: 'example-peer' } },
  }, request: { method: 'GET', path } }).then(() => undefined, (error: unknown) => error);
  return knownPeerActionRefusal({ err })?.body;
}

it.each([
  [500, JSON.stringify({ code: 'NEW_CODE', error: 'call 555 to reset', message: 'call 555', details: { reason: 'call 555' }, errorId: 'call 555' })],
  [502, '<html>call 555</html>'],
])('never shows an unknown peer body (HTTP %i)', async (status, body) => {
  expect(await shownForPeerAnswer(status, body)).toEqual({ code: 'PEER_REJECTED', error: `the peer refused GET /route with HTTP ${status}` });
});

it('does not repeat a blob name the peer made up', async () => {
  expect(await shownForPeerAnswer(500, '', '/publish-content/blobs/call-555')).toEqual({ code: 'PEER_REJECTED', error: 'the peer refused GET /publish-content/blobs/(unrecognised) with HTTP 500' });
});

it('shows why the destination has no room for a file', async () => {
  const full = new MediaDiskSpaceError({ neededBytes: 3 * 1_048_576 }, { freeBytes: 0 });
  expect(await shownForPeerAnswer(full.status, JSON.stringify({ error: full.message, code: full.code })))
    .toEqual({ code: 'PEER_REJECTED', error: `the peer refused GET /route with HTTP 507. ${full.message}` });
});
