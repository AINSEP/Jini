import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../../lib/api.mjs';
import { pagesAddress } from '../../lib/pages-upload.mjs';
import { resolvePublicAddress } from '../../lib/public-address.mjs';
import { createTarget, workersAddress } from '../../lib/target.mjs';
import { fixture, credential, json, routes } from '../../lib/__tests__/fixture.mjs';

// A site names itself (canonical link, og:url, sitemap) with a custom domain of its own Pages project or
// Worker once Cloudflare reports that domain live; otherwise it keeps the platform address.
const NAME = 'site-resource';
const PAGES = 'cloudflare-pages';
const WORKERS = 'cloudflare-workers';
const TARGETS = [PAGES, WORKERS];
const FALLBACK = { [PAGES]: `https://${NAME}.pages.dev`, [WORKERS]: `https://${NAME}.acct.workers.dev` };
const files = [{ file: 'index.html', data: '<h1>Hello</h1>', contentType: 'text/html' }];
const pagesList = new RegExp(`/pages/projects/${NAME}/domains$`);
const certificatePacks = /\/zones\/([^/]+)\/ssl\/certificate_packs$/;
const subdomain = ['/workers/subdomain', null, () => json({ subdomain: 'acct' })];

const pagesRow = (name, status = 'active') => ({ id: `row-${name}`, name, status });
const binding = (hostname, extra = {}) => ({ id: `binding-${hostname}`, hostname, service: NAME, environment: 'production', enabled: true, zone_id: 'zone-a', ...extra });
const certificate = (...hosts) => ({ status: 'active', hosts });

/** Read-only: any write fails the test. */
function readOnly(rows) {
  const answer = routes(rows);
  return request => {
    assert.equal(request.init.method ?? 'GET', 'GET', `wrote ${request.url}`);
    return answer(request);
  };
}

/** What Cloudflare says about the hostnames attached to this project or Worker. A Worker hostname is
 * live when its certificate is active; a Pages hostname when its status is active. */
function attached({ targetId, hosts }) {
  if (targetId === PAGES) return [[pagesList, null, () => json(hosts.map(({ host, live = true }) => pagesRow(host, live ? 'active' : 'pending')))]];
  const certified = hosts.filter(({ live = true }) => live).map(({ host }) => host);
  return [
    ['/workers/domains', null, () => json(hosts.map(({ host }) => binding(host)))],
    [certificatePacks, null, () => json(certified.length > 0 ? [certificate(...certified)] : [])],
    subdomain,
  ];
}
const hostsOf = (...names) => names.map(host => ({ host }));

/** The lookup alone, as `resolvePublicUrl` runs it. */
async function lookup({ targetId, respond, customDomain }) {
  const f = fixture({ respond });
  const api = createApi({ credential, kit: f.kit });
  const fallbackUrl = () => targetId === WORKERS ? workersAddress({ api, kit: f.kit, resourceName: NAME }) : pagesAddress({ resourceName: NAME });
  const address = await resolvePublicAddress({ api, kit: f.kit, targetId, resourceName: NAME, customDomain, fallbackUrl });
  return { ...address, f };
}

/** `resolvePublicUrl` then `publish` on one target, as the host does; hosting itself is a stub. */
async function publishOn({ targetId, respond }) {
  const f = fixture({ respond });
  const target = createTarget({ credential, config: { resourceName: NAME }, kit: f.kit, targetId, upload: async () => ({ url: FALLBACK[targetId], deploymentId: 'deployment' }) });
  const url = await target.resolvePublicUrl({ projectName: 'demo' });
  const resolveCalls = f.calls.length;
  const result = await target.publish({ projectName: 'demo', files });
  return { f, url, result, resolveCalls, notes: result.providerMetadata.publicAddressNotes };
}

/** Fails the first `failures` requests the way `failure` says, then answers from `rows`. */
function failingFirst({ failures, failure, rows }) {
  const answer = readOnly(rows);
  return request => request.index <= failures ? failure() : answer(request);
}
const failureKinds = {
  'a 503': () => json({}, 503),
  'a 429': () => json({}, 429),
  'a network error': () => { throw new TypeError('network down'); },
  'an unreadable body': () => new Response('<html>gateway</html>', { status: 200 }),
};
const refusedLists = [[/\/domains$/, null, () => json({}, 403)], subdomain];

for (const targetId of TARGETS) {
  test(`${targetId}: a live attached custom domain is used when this publish passes no customDomain, and says nothing`, async () => {
    const { url, notes, result, f, resolveCalls } = await publishOn({ targetId, respond: readOnly(attached({ targetId, hosts: hostsOf('www.example.com') })) });
    assert.equal(url, 'https://www.example.com');
    assert.equal(notes, undefined);
    assert.equal(result.status, 'ready');
    // One read of the domains; a Worker adds one certificate read, and needs no workers.dev read for this.
    assert.equal(resolveCalls, targetId === PAGES ? 1 : 2);
    assert.ok(f.calls.every(call => (call.init.method ?? 'GET') === 'GET'));
    assert.ok(!f.calls.some(call => call.url.endsWith('/workers/subdomain')));
  });

  test(`${targetId}: the requested domain wins when it is live, even over a shorter live name`, async () => {
    const respond = readOnly(attached({ targetId, hosts: hostsOf('ex.co', 'www.example.com') }));
    assert.equal((await lookup({ targetId, respond, customDomain: 'WWW.Example.com.' })).url, 'https://www.example.com');
    // The target passes its own config.customDomain on to the same lookup.
    const f = fixture({ respond });
    const target = createTarget({ credential, config: { resourceName: NAME, customDomain: 'www.example.com' }, kit: f.kit, targetId, upload: async () => ({}) });
    assert.equal(await target.resolvePublicUrl({ projectName: 'demo' }), 'https://www.example.com');
  });

  test(`${targetId}: several live domains give the same answer in either API order: shortest name, then alphabetical`, async () => {
    const hosts = hostsOf('b.example.org', 'www.example.com', 'example.com', 'a.example.com');
    for (const order of [hosts, [...hosts].reverse()]) {
      assert.equal((await lookup({ targetId, respond: readOnly(attached({ targetId, hosts: order })) })).url, 'https://example.com');
    }
    const same = hostsOf('bb.example.com', 'aa.example.com');
    for (const order of [same, [...same].reverse()]) {
      assert.equal((await lookup({ targetId, respond: readOnly(attached({ targetId, hosts: order })) })).url, 'https://aa.example.com');
    }
  });

  test(`${targetId}: wildcard and platform names are never the address`, async () => {
    const hosts = hostsOf('*.example.com', `${NAME}.pages.dev`, `${NAME}.acct.workers.dev`, 'www.example.com');
    assert.equal((await lookup({ targetId, respond: readOnly(attached({ targetId, hosts })) })).url, 'https://www.example.com');
  });

  test(`${targetId}: a domain that is not live yet falls back, names it, and tells the person to publish again`, async () => {
    const { url, notes, result } = await publishOn({ targetId, respond: readOnly(attached({ targetId, hosts: [{ host: 'example.com', live: false }] })) });
    assert.equal(url, FALLBACK[targetId]);
    assert.equal(notes.length, 1);
    assert.match(notes[0], /^example\.com is not confirmed as live at Cloudflare yet/);
    assert.ok(notes[0].includes(new URL(FALLBACK[targetId]).hostname));
    assert.match(notes[0], /Publish again/);
    // A note never changes the outcome.
    assert.equal(result.status, 'ready');
    assert.doesNotMatch(result.statusMessage, /example\.com/);
  });

  test(`${targetId}: a live domain is used when the requested one is not live yet, and the note names both`, async () => {
    const hosts = [{ host: 'example.com', live: false }, { host: 'old.example.org' }];
    const { url, notes } = await lookup({ targetId, customDomain: 'example.com', respond: readOnly(attached({ targetId, hosts })) });
    assert.equal(url, 'https://old.example.org');
    assert.deepEqual(notes, ['example.com is not confirmed as live at Cloudflare yet, so this publish uses old.example.org in search links instead. Publish again once the domain is active.']);
  });

  test(`${targetId}: a pending domain nobody asked for, beside a live one, stays quiet`, async () => {
    const hosts = [{ host: 'new.example.com', live: false }, { host: 'old.example.org' }];
    const { url, notes } = await lookup({ targetId, respond: readOnly(attached({ targetId, hosts })) });
    assert.equal(url, 'https://old.example.org');
    assert.deepEqual(notes, []);
  });

  test(`${targetId}: a requested domain that is not attached at all, beside a live one, is named too`, async () => {
    const { url, notes } = await lookup({ targetId, customDomain: 'example.com', respond: readOnly(attached({ targetId, hosts: hostsOf('old.example.org') })) });
    assert.equal(url, 'https://old.example.org');
    assert.match(notes[0], /^example\.com is not confirmed as live at Cloudflare yet, so this publish uses old\.example\.org in search links instead/);
  });

  test(`${targetId}: a requested domain that is not attached yet (the first publish) falls back, with a note`, async () => {
    const { url, notes } = await lookup({ targetId, customDomain: 'example.com', respond: readOnly(attached({ targetId, hosts: [] })) });
    assert.equal(url, FALLBACK[targetId]);
    assert.equal(notes.length, 1);
    assert.match(notes[0], /^example\.com is not confirmed as live at Cloudflare yet/);
  });

  test(`${targetId}: no custom domain anywhere keeps the platform address with no note`, async () => {
    const { url, notes } = await lookup({ targetId, respond: readOnly(attached({ targetId, hosts: [] })) });
    assert.equal(url, FALLBACK[targetId]);
    assert.deepEqual(notes, []);
  });

  test(`${targetId}: an invalid requested domain does not fail the lookup (publish refuses it itself)`, async () => {
    const { url, notes } = await lookup({ targetId, customDomain: 'https://not a host', respond: readOnly(attached({ targetId, hosts: hostsOf('www.example.com') })) });
    assert.equal(url, 'https://www.example.com');
    assert.deepEqual(notes, []);
  });

  for (const [kind, failure] of Object.entries(failureKinds)) {
    test(`${targetId}: ${kind} on the first read is retried once after a short wait and then used`, async () => {
      const rows = attached({ targetId, hosts: hostsOf('www.example.com') });
      const { url, notes, f } = await lookup({ targetId, respond: failingFirst({ failures: 1, failure, rows }) });
      assert.equal(url, 'https://www.example.com');
      assert.deepEqual(notes, []);
      assert.equal(f.kit.now(), 1000);
      assert.equal(f.calls.length, targetId === PAGES ? 2 : 3);
      assert.ok(f.calls.every(call => (call.init.method ?? 'GET') === 'GET'));
    });

    test(`${targetId}: ${kind} twice stops looking, falls back, and says it could not confirm`, async () => {
      const rows = attached({ targetId, hosts: hostsOf('www.example.com') });
      const { url, notes, f } = await lookup({ targetId, customDomain: 'www.example.com', respond: failingFirst({ failures: 2, failure, rows }) });
      assert.equal(url, FALLBACK[targetId]);
      assert.equal(f.calls.length, targetId === PAGES ? 2 : 3, 'two lookups, then only the workers.dev read');
      assert.equal(f.kit.now(), 1000, 'one wait, not one per failure');
      assert.equal(notes.length, 1);
      assert.match(notes[0], /^Couldn't confirm www\.example\.com with Cloudflare/);
      assert.match(notes[0], /Publish again to retry/);
    });
  }

  test(`${targetId}: a lookup that fails twice does not fail the publish, and its note rides on the publish result`, async () => {
    const rows = attached({ targetId, hosts: [] });
    const { url, notes, result } = await publishOn({ targetId, respond: failingFirst({ failures: 2, failure: failureKinds['a 503'], rows }) });
    assert.equal(url, FALLBACK[targetId]);
    assert.equal(result.status, 'ready');
    assert.deepEqual(result.notes, notes);
    assert.match(notes[0], /^Couldn't confirm this site's custom domains with Cloudflare/);
  });

  test(`${targetId}: a 403 is an answer: no retry, no wait, a quiet fallback`, async () => {
    const { url, notes, f } = await lookup({ targetId, respond: readOnly(refusedLists) });
    assert.equal(url, FALLBACK[targetId]);
    assert.deepEqual(notes, []);
    assert.equal(f.kit.now(), 0);
    assert.equal(f.calls.length, targetId === PAGES ? 1 : 2, 'one refused read, then only the workers.dev read');
  });

  test(`${targetId}: a refused lookup still names a requested domain that could not be confirmed`, async () => {
    const { url, notes } = await lookup({ targetId, customDomain: 'example.com', respond: readOnly(refusedLists) });
    assert.equal(url, FALLBACK[targetId]);
    assert.match(notes[0], /^example\.com is not confirmed as live at Cloudflare yet/);
  });
}

test('Pages: a project that does not exist yet (404) keeps pages.dev, with no retry and no failure', async () => {
  const { url, notes, f, resolveCalls, result } = await publishOn({ targetId: PAGES, respond: readOnly([[pagesList, null, () => json({}, 404)]]) });
  assert.equal(url, FALLBACK[PAGES]);
  assert.equal(notes, undefined);
  assert.equal(resolveCalls, 1);
  assert.equal(f.kit.now(), 0);
  assert.equal(result.status, 'ready');
});

test('Pages: only a hostname the project reports active counts, whatever other status its list gives', async () => {
  for (const status of ['initializing', 'pending', 'deactivated', 'blocked', 'error']) {
    const rows = [[pagesList, null, () => json([pagesRow('example.com', status)])]];
    const { url, notes } = await lookup({ targetId: PAGES, respond: readOnly(rows) });
    assert.equal(url, FALLBACK[PAGES], status);
    assert.match(notes[0], /^example\.com is not confirmed as live/, status);
  }
});

test('Workers: bindings for another service, disabled, in another environment, or without a certificate are not live', async () => {
  const bindings = [
    binding('other.example.com', { service: 'other-worker' }),
    binding('off.example.com', { enabled: false }),
    binding('stage.example.com', { environment: 'staging' }),
    binding('nocert.example.com'),
    binding('wrongcert.example.com'),
  ];
  const packs = [certificate('other.example.com', 'off.example.com', 'stage.example.com'), { status: 'pending', hosts: ['wrongcert.example.com'] }];
  const rows = [['/workers/domains', null, () => json(bindings)], [certificatePacks, null, () => json(packs)], subdomain];
  const { url, notes } = await lookup({ targetId: WORKERS, respond: readOnly(rows) });
  assert.equal(url, FALLBACK[WORKERS]);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^nocert\.example\.com, wrongcert\.example\.com are not confirmed as live/);
  assert.doesNotMatch(notes[0], /other\.example\.com|off\.example\.com|stage\.example\.com/);
});

test('Workers: a wildcard certificate covers its own level only, as at publish time', async () => {
  const wildcard = [certificatePacks, null, () => json([certificate('*.example.com')])];
  const both = [['/workers/domains', null, () => json([binding('www.example.com'), binding('a.b.example.com')])], wildcard, subdomain];
  assert.equal((await lookup({ targetId: WORKERS, respond: readOnly(both) })).url, 'https://www.example.com');
  const deeper = [['/workers/domains', null, () => json([binding('a.b.example.com')])], wildcard, subdomain];
  assert.equal((await lookup({ targetId: WORKERS, respond: readOnly(deeper) })).url, FALLBACK[WORKERS]);
});

test('Workers: the certificate is read from the zone the binding names, once per zone, with no zoneId configured', async () => {
  const rows = [
    ['/workers/domains', null, () => json([binding('a.example.com', { zone_id: 'zone-b' }), binding('b.example.com', { zone_id: 'zone-b' }), binding('c.example.org', { zone_id: 'zone-c' })])],
    [certificatePacks, null, ({ url }) => json(url.pathname.includes('/zones/zone-c/') ? [certificate('c.example.org')] : [])],
    subdomain,
  ];
  const { url, f } = await lookup({ targetId: WORKERS, respond: readOnly(rows) });
  assert.equal(url, 'https://c.example.org');
  const reads = f.calls.map(call => new URL(call.url).pathname).filter(path => certificatePacks.test(path));
  assert.deepEqual(reads.map(path => path.match(certificatePacks)[1]), ['zone-b', 'zone-c']);
});

test('Workers: a binding without a zone cannot show a certificate, so it is not live', async () => {
  const rows = [['/workers/domains', null, () => json([binding('example.com', { zone_id: undefined })])], subdomain];
  const { url, f } = await lookup({ targetId: WORKERS, respond: readOnly(rows) });
  assert.equal(url, FALLBACK[WORKERS]);
  assert.ok(!f.calls.some(call => certificatePacks.test(new URL(call.url).pathname)), 'no zone, no certificate read');
});

const SSL_PERMISSION = 'Give the Cloudflare token Zone \u2192 SSL and Certificates \u2192 Read, then publish again.';
/** A Worker whose certificate reads answer `refused` for the zones named there and succeed for the rest. */
function workerWithRefusedCertificates({ bindings, refused, status = 403 }) {
  return readOnly([
    ['/workers/domains', null, () => json(bindings)],
    [certificatePacks, null, ({ url }) => {
      const zone = url.pathname.match(certificatePacks)[1];
      if (refused.includes(zone)) return json({}, status);
      return json(bindings.filter(item => item.zone_id === zone).map(item => certificate(item.hostname)));
    }],
    subdomain,
  ]);
}

test('Workers: a refused certificate read passes that name over and the next name, in another zone, is still checked', async () => {
  const bindings = [binding('a.example.com', { zone_id: 'zone-b' }), binding('c.example.org', { zone_id: 'zone-c' })];
  const respond = workerWithRefusedCertificates({ bindings, refused: ['zone-b'] });
  const quiet = await lookup({ targetId: WORKERS, respond });
  assert.equal(quiet.url, 'https://c.example.org');
  assert.deepEqual(quiet.notes, [], 'a name nobody asked for, beside a live one, stays quiet');
  assert.equal(quiet.f.kit.now(), 0, 'a refusal is not retried');
  assert.equal(quiet.f.calls.length, 3, 'domains, the refused zone, the live zone');
  const asked = await lookup({ targetId: WORKERS, respond, customDomain: 'a.example.com' });
  assert.equal(asked.url, 'https://c.example.org');
  assert.deepEqual(asked.notes, [`Couldn't check the certificate for a.example.com, so this publish uses c.example.org in search links. ${SSL_PERMISSION}`]);
});

for (const status of [401, 403]) {
  test(`Workers: a ${status} on the certificate read with nothing else live falls back and names the permission, with no retry`, async () => {
    const bindings = [binding('a.example.com', { zone_id: 'zone-b' }), binding('b.example.com', { zone_id: 'zone-b' })];
    const { url, notes, f } = await lookup({ targetId: WORKERS, respond: workerWithRefusedCertificates({ bindings, refused: ['zone-b'], status }) });
    assert.equal(url, FALLBACK[WORKERS]);
    assert.deepEqual(notes, [`Couldn't check the certificate for a.example.com, b.example.com, so this publish uses ${new URL(FALLBACK[WORKERS]).hostname} in search links. ${SSL_PERMISSION}`]);
    assert.equal(f.kit.now(), 0);
    assert.equal(f.calls.length, 3, 'domains, one refused read for the shared zone, workers.dev');
  });
}

test('Workers: a refused certificate read other than 401 or 403 is the ordinary "not confirmed" note, with no permission advice', async () => {
  const bindings = [binding('example.com')];
  const { url, notes, f } = await lookup({ targetId: WORKERS, respond: workerWithRefusedCertificates({ bindings, refused: ['zone-a'], status: 400 }) });
  assert.equal(url, FALLBACK[WORKERS]);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^example\.com is not confirmed as live at Cloudflare yet/);
  assert.doesNotMatch(notes[0], /SSL and Certificates/);
  assert.equal(f.kit.now(), 0);
});

test('Workers: a certificate read that gets no answer (503) is retried once and, still failing, falls back with the could-not-confirm note', async () => {
  const rows = [['/workers/domains', null, () => json([binding('example.com')])], [certificatePacks, null, () => json({}, 503)], subdomain];
  const { url, notes, f } = await lookup({ targetId: WORKERS, respond: readOnly(rows) });
  assert.equal(url, FALLBACK[WORKERS]);
  assert.match(notes[0], /^Couldn't confirm this site's custom domains with Cloudflare/);
  assert.equal(f.kit.now(), 1000);
  assert.equal(f.calls.length, 5, 'domains and certificate twice, then workers.dev');
});

test('Workers: a refusal on one zone does not hide a no-answer on the next: the whole lookup is retried', async () => {
  const bindings = [binding('a.example.com', { zone_id: 'zone-b' }), binding('c.example.org', { zone_id: 'zone-c' })];
  let reads = 0;
  const answer = workerWithRefusedCertificates({ bindings, refused: ['zone-b'] });
  const respond = request => (certificatePacks.test(request.url.pathname) && request.url.pathname.includes('zone-c') && (reads += 1) === 1 ? json({}, 503) : answer(request));
  const { url, f } = await lookup({ targetId: WORKERS, respond });
  assert.equal(url, 'https://c.example.org');
  assert.equal(f.kit.now(), 1000);
});

test('Workers: a live custom domain does not need the account workers.dev subdomain; without one the old refusal stays', async () => {
  const noSubdomain = ['/workers/subdomain', null, () => json({}, 404)];
  const live = [...attached({ targetId: WORKERS, hosts: hostsOf('www.example.com') }).slice(0, 2), noSubdomain];
  assert.equal((await lookup({ targetId: WORKERS, respond: readOnly(live) })).url, 'https://www.example.com');
  const none = [...attached({ targetId: WORKERS, hosts: [] }).slice(0, 2), noSubdomain];
  await assert.rejects(lookup({ targetId: WORKERS, respond: readOnly(none) }), /CLOUDFLARE_SUBDOMAIN_REQUIRED/);
});

test('notes are kept for one publish only, and a publish with no lookup before it carries none', async () => {
  const f = fixture({ respond: readOnly(attached({ targetId: PAGES, hosts: [{ host: 'example.com', live: false }] })) });
  const target = createTarget({ credential, config: { resourceName: NAME }, kit: f.kit, targetId: PAGES, upload: async () => ({ url: FALLBACK[PAGES], deploymentId: 'd' }) });
  assert.equal((await target.publish({ projectName: 'demo', files })).providerMetadata.publicAddressNotes, undefined);
  await target.resolvePublicUrl({ projectName: 'demo' });
  assert.equal((await target.publish({ projectName: 'demo', files })).providerMetadata.publicAddressNotes.length, 1);
  assert.equal((await target.publish({ projectName: 'demo', files })).providerMetadata.publicAddressNotes, undefined);
});
