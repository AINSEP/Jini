import { expect, test, vi } from 'vitest';
import { ToolInputError } from '@jini-ai/core';
import { domainDnsInstructions, inspectDomainDns, planDomainDns, verifyDomainDns, verifyDueDomainBindings } from '../dns-changes.js';
import { dnsFixture, hostname, mailRequirement, now, ns1, siteRequirement } from './site-dns.fixture.js';
import { providerOk, providerUnknown } from "@jini-ai/core/provider-registry";
import { createDnsProviderRegistry } from "../../registry.js";
import { createManualDnsProvider } from "../../manual.js";
import type { DnsProvider } from "../../contract.js";

const request = { hostname, requirements: [siteRequirement] };

test('plans and renders a missing apex record without starting tracking', async () => {
  const f = dnsFixture();
  const { planned, instructions, verification, binding } = await inspectDomainDns(request, f.deps);
  expect(planned).toMatchObject({ hostname, providerId: 'manual', zone: hostname, zoneFound: true, blockers: [], plan: {
    inventory: 'complete', changes: [{ op: 'create', after: { name: hostname, type: 'A', values: ['192.0.2.18'] } }],
  } });
  expect(instructions.rows).toMatchObject([{ action: 'add', type: 'A', name: hostname, host: '@', value: '192.0.2.18' }]);
  expect(verification).toMatchObject({ state: 'pending' });
  expect(binding).toBeNull();
  expect(await f.bindings.get({ hostname })).toBeNull();
});

test('no discovered zone still yields copyable instructions but never claims current inventory', async () => {
  const f = dnsFixture({ ns: {} });
  const { planned, instructions } = await domainDnsInstructions(request, f.deps);
  expect(planned).toMatchObject({ zone: hostname, zoneFound: false, delegation: null, plan: { inventory: 'unknown' } });
  expect(planned.blockers).toContainEqual(expect.objectContaining({ code: 'zone_not_found', name: hostname }));
  expect(instructions.rows).toMatchObject([{ action: 'add', host: '@', type: 'A', value: '192.0.2.18' }]);
});

test('rejects requirements served by a delegated child or outside the zone before reading records', async () => {
  const child = `child.${hostname}`;
  const outside = 'outside.example.net';
  const f = dnsFixture({ ns: { [hostname]: [ns1], [child]: ['ns.child.test'] } });
  const action = planDomainDns({ hostname, requirements: [{ ...siteRequirement, records: [
    { type: 'A', name: outside, value: '192.0.2.17' }, { type: 'A', name: child, value: '192.0.2.18' },
  ] }] }, f.deps);
  await expect(action).rejects.toBeInstanceOf(ToolInputError);
  await expect(action).rejects.toHaveProperty('message', `dns_plan: ${outside} (outside it), ${child} (served by the delegated zone ${child}) is not in the zone ${hostname} that serves ${hostname}; plan and verify each zone separately.`);
  expect(f.resolver.queries).toEqual([`NS ${hostname}`, `NS ${child}`]);
});

test('checks CAA above a delegated child using the parent zone inventory', async () => {
  const f = dnsFixture({ ns: { [hostname]: [ns1], 'example.test': ['ns.parent.test'] }, records: {
    'ns.parent.test|example.test|CAA': ['0 issue "other-ca.test"'],
  } });
  const result = await planDomainDns({ hostname, requirements: [{ ...siteRequirement, caa: { issuer: 'expected-ca.test' } }] }, f.deps);
  expect(result.blockers).toContainEqual(expect.objectContaining({ code: 'caa_excludes_issuer', name: hostname }));
  expect(f.resolver.queries).toContain('ns.parent.test example.test CAA');
});

test('tracking persists a pending check then a due sweep marks its exact record propagated', async () => {
  const f = dnsFixture();
  const first = await verifyDomainDns(request, f.deps);
  expect(first.binding).toMatchObject({ hostname, status: 'pending', attempt: 0, version: 1, startedAt: now, nextCheckAt: '2026-11-27T20:00:30.000Z', lastCheckedAt: now });
  expect(await f.bindings.get({ hostname })).toEqual(first.binding);
  f.records[`${hostname}|A`] = ['192.0.2.18'];
  const sweepNow = '2026-11-27T20:00:30.000Z';
  expect(await verifyDueDomainBindings({ limit: 5 }, { ...f.deps, now: () => Date.parse(sweepNow) })).toEqual([hostname]);
  expect(f.bindings.listDue.mock.calls).toEqual([[{ now: sweepNow, limit: 5 }]]);
  expect(await f.bindings.get({ hostname })).toMatchObject({
    status: 'propagated', version: 2, attempt: 1, nextCheckAt: null, lastCheckedAt: sweepNow,
    lastResult: { state: 'propagated', records: [{ type: 'A', name: hostname, value: '192.0.2.18', state: 'propagated' }] },
  });
});

test('a lost CAS reads the winning requirement instead of saving stale DNS evidence', async () => {
  const f = dnsFixture();
  const first = await verifyDomainDns(request, f.deps);
  const winner = { ...first.binding, version: 2, requirements: [{ ...siteRequirement, records: [{ type: 'A' as const, name: hostname, value: '192.0.2.22' }] }] };
  await f.bindings.put({ binding: winner, now, expectedVersion: 1 });
  f.bindings.get.mockResolvedValueOnce(first.binding);
  f.records[`${hostname}|A`] = ['192.0.2.22'];
  const result = await verifyDomainDns({ hostname }, f.deps);
  expect(result.binding).toMatchObject({ version: 3, status: 'propagated', requirements: winner.requirements });
  expect(f.bindings.put.mock.calls.slice(-2).map(([request]) => request.expectedVersion)).toEqual([1, 2]);
  expect(await f.bindings.get({ hostname })).toEqual(result.binding);
});

test('a binding still losing every CAS reports exhaustion without inserting a row', async () => {
  const f = dnsFixture();
  f.bindings.put.mockResolvedValue(false);
  const result = verifyDomainDns(request, f.deps);
  await expect(result).rejects.toBeInstanceOf(ToolInputError);
  await expect(result).rejects.toHaveProperty('message', `dns_verify: ${hostname} kept changing while it was being checked (3 attempts); try again.`);
  expect(f.bindings.put.mock.calls.map(([request]) => request.expectedVersion)).toEqual([null, null, null]);
  expect(await f.bindings.get({ hostname })).toBeNull();
});

test('an explicitly empty requirements list does not silently reuse a tracked binding', async () => {
  const f = dnsFixture();
  await verifyDomainDns(request, f.deps);
  f.resolver.queries.length = 0;
  await expect(planDomainDns({ hostname, requirements: [] }, f.deps)).rejects.toMatchObject({
    constructor: ToolInputError,
    message: `dns_plan: no DNS requirements are saved for ${hostname}; pass requirements (the records the host or mail provider asked for).`,
  });
  expect(f.resolver.queries).toEqual([]);
  expect((await f.bindings.get({ hostname }))?.requirements).toEqual([siteRequirement]);
});

test('an uninstalled DNS provider cannot silently reroute a saved binding to the manual provider', async () => {
  const f = dnsFixture();
  const { binding } = await verifyDomainDns(request, f.deps);
  await f.bindings.put({ binding: { ...binding, version: binding.version + 1, providerId: 'uninstalled' }, now, expectedVersion: 1 });
  f.resolver.queries.length = 0;
  await expect(planDomainDns({ hostname }, f.deps)).rejects.toMatchObject({
    constructor: ToolInputError, message: `dns_plan: the DNS provider 'uninstalled' saved for ${hostname} is not installed.`,
  });
  expect(f.resolver.queries).toEqual([]);
});

test('planning renders the host blocker when a discovered zone is not delegated or delegation is unreadable', async () => {
  for (const [answer, code, state, message] of [
    ['nxdomain', 'not_delegated', 'not_delegated', `${hostname} has no NS delegation in its parent zone.`],
    ['timeout', 'delegation_unknown', 'unknown', `The delegation of ${hostname} could not be read: DNS lookup failed.`],
  ] as const) {
    const f = dnsFixture({ ns: { [hostname]: answer } });
    const findZone = vi.fn<DnsProvider['findZone']>().mockResolvedValue(providerOk({ value: { zone: hostname, ref: 'provider-zone-7' } }));
    const listRecords = vi.fn<DnsProvider['listRecords']>(() => { throw new Error('Undelegated zone must not be read'); });
    const provider: DnsProvider = { ...createManualDnsProvider({ resolver: f.resolver }), id: 'managed', findZone, listRecords };
    const registry = createDnsProviderRegistry({ resolver: f.resolver }, { seed: [provider] });
    const { binding } = await verifyDomainDns(request, f.deps);
    await f.bindings.put({ binding: { ...binding, version: 2, providerId: 'managed' }, now, expectedVersion: 1 });
    const result = await planDomainDns({ hostname }, { ...f.deps, registry });
    expect(result).toMatchObject({ providerId: 'managed', zoneFound: true, delegation: { state }, plan: { inventory: 'unknown', changes: [] } });
    expect(result.blockers).toContainEqual({ name: hostname, code, message });
    expect(findZone).toHaveBeenCalledExactlyOnceWith(f.deps.context, { hostname });
    expect(listRecords).not.toHaveBeenCalled();
  }
});

test('dns instructions include provider mail records and a monitoring hint using the real planner', async () => {
  const f = dnsFixture();
  const mailRequirements = vi.fn(async () => mailRequirement);
  const result = await domainDnsInstructions({ ...request, include: ['mail'] }, { ...f.deps, mailRequirements });
  expect(mailRequirements).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws' });
  expect(result.instructions.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'A', host: '@', value: '192.0.2.18' }),
    expect.objectContaining({ type: 'MX', host: '@', value: 'mx.mail.test', priority: 17, ttl: 120 }),
    expect.objectContaining({ type: 'TXT', host: '_dmarc', value: 'v=DMARC1; p=none' }),
  ]));
  expect(result.instructions.rows).toHaveLength(3);
  expect(await f.bindings.get({ hostname })).toBeNull();
});

test('tracking times out at the 48-hour cap and an explicit retry starts a fresh window', async () => {
  const f = dnsFixture();
  await verifyDomainDns(request, f.deps);
  const expiredAt = '2026-11-29T20:00:00.000Z';
  const ports = { ...f.deps, now: () => Date.parse(expiredAt) };
  const expired = await verifyDomainDns({ hostname }, ports);
  expect(expired.binding).toMatchObject({ status: 'timeout', attempt: 1, version: 2, startedAt: now, nextCheckAt: null, lastCheckedAt: expiredAt });
  const retry = await verifyDomainDns({ hostname }, ports);
  expect(retry.binding).toMatchObject({ status: 'pending', attempt: 0, version: 3, startedAt: expiredAt, nextCheckAt: '2026-11-29T20:00:30.000Z' });
  expect(await f.bindings.get({ hostname })).toEqual(retry.binding);
});

test('the scheduled sweep skips a binding when its save loses a concurrent version change', async () => {
  const f = dnsFixture();
  const { binding } = await verifyDomainDns(request, f.deps);
  f.bindings.put.mockResolvedValueOnce(false);
  const sweepNow = '2026-11-27T20:00:30.000Z';
  expect(await verifyDueDomainBindings({ limit: 1 }, { ...f.deps, now: () => Date.parse(sweepNow) })).toEqual([]);
  expect(f.bindings.put.mock.calls.at(-1)?.[0]).toMatchObject({ expectedVersion: 1, now: sweepNow });
  expect(await f.bindings.get({ hostname })).toEqual(binding);
});

test('providers without their own instructions get canonical rows for the tracked zone', async () => {
  const f = dnsFixture();
  const { instructions: _instructions, ...provider } = createManualDnsProvider({ resolver: f.resolver });
  const registry = createDnsProviderRegistry({ resolver: f.resolver }, { seed: [{ ...provider, id: 'generic' }] });
  const { binding } = await verifyDomainDns(request, f.deps);
  await f.bindings.put({ binding: { ...binding, providerId: 'generic', version: 2 }, now, expectedVersion: 1 });
  expect(await domainDnsInstructions({ hostname }, { ...f.deps, registry })).toMatchObject({
    planned: { providerId: 'generic', zone: hostname },
    instructions: { zone: hostname, rows: [{ name: hostname, type: 'A', host: '@', action: 'add', value: '192.0.2.18' }] },
  });
  expect((await f.bindings.get({ hostname }))?.version).toBe(2);
});

async function managedFixture(required: Pick<DnsProvider, 'findZone' | 'listRecords'>) {
  const f = dnsFixture({ ns: { [hostname]: [ns1] } });
  const { binding } = await verifyDomainDns(request, f.deps);
  await f.bindings.put({ binding: { ...binding, providerId: 'managed', version: 2 }, now, expectedVersion: 1 });
  const provider = { ...createManualDnsProvider({ resolver: f.resolver }), id: 'managed', ...required };
  const registry = createDnsProviderRegistry({ resolver: f.resolver }, { seed: [provider] });
  return { ...f, ports: { ...f.deps, registry } };
}

test.each(['missing', 'unreadable'] as const)('uses the saved zone when provider discovery is %s', async mode => {
  const findZone = vi.fn<DnsProvider['findZone']>().mockResolvedValue(mode === 'missing'
    ? providerOk({ value: null }) : providerUnknown({ code: 'provider_unavailable', message: 'Zone API unavailable' }));
  const listRecords = vi.fn<DnsProvider['listRecords']>();
  const f = await managedFixture({ findZone, listRecords });
  const saved = await f.bindings.get({ hostname });
  if (!saved) throw new Error('Missing saved binding');
  await f.bindings.put({ binding: { ...saved, zone: 'saved.example.test', version: 3 }, now, expectedVersion: 2 });
  const result = await planDomainDns({ hostname }, f.ports);
  expect(result).toMatchObject({ zone: 'saved.example.test', zoneFound: false, delegation: null,
    plan: { inventory: 'unknown', changes: [] },
  });
  expect(result.blockers).toContainEqual({ code: 'zone_not_found', name: hostname,
    message: `No DNS zone serving ${hostname} could be found, so its current records were not read.`,
    suggestion: 'Check that the domain is registered and has nameservers, then plan again.',
  });
  expect(findZone).toHaveBeenCalledExactlyOnceWith(f.deps.context, { hostname });
  expect(listRecords).not.toHaveBeenCalled();
  expect((await f.bindings.get({ hostname }))?.version).toBe(3);
});

test.each(['missing', 'unreadable'] as const)('a %s child lookup does not prove a separate delegated authority', async mode => {
  const child = `www.${hostname}`;
  const findZone = vi.fn<DnsProvider['findZone']>(async (_context, input) => input.hostname === hostname
    ? providerOk({ value: { zone: hostname, ref: 'managed-zone' } })
    : mode === 'missing' ? providerOk({ value: null }) : providerUnknown({ code: 'provider_unavailable', message: 'Cannot locate child' }));
  const listRecords = vi.fn<DnsProvider['listRecords']>().mockResolvedValue(providerOk({ value: { records: [], inventory: 'complete' } }));
  const f = await managedFixture({ findZone, listRecords });
  const result = await planDomainDns({ hostname, requirements: [{ ...siteRequirement, records: [{ type: 'A', name: child, value: '192.0.2.19' }] }] }, f.ports);
  expect(result.blockers).toEqual([]);
  expect(result.plan).toMatchObject({ inventory: 'complete', changes: [{ op: 'create', after: { name: child, type: 'A', values: ['192.0.2.19'] } }] });
  expect(findZone.mock.calls).toEqual([[f.deps.context, { hostname }], [f.deps.context, { hostname: child }]]);
  expect(listRecords).toHaveBeenCalledExactlyOnceWith(f.deps.context, { zoneRef: 'managed-zone', names: [child] });
});

test('a parent with no serving zone adds no CAA restriction and is never listed', async () => {
  const findZone = vi.fn<DnsProvider['findZone']>(async (_context, input) => providerOk({ value: input.hostname === hostname ? { zone: hostname, ref: 'managed-zone' } : null }));
  const listRecords = vi.fn<DnsProvider['listRecords']>().mockResolvedValue(providerOk({ value: { records: [], inventory: 'complete' } }));
  const f = await managedFixture({ findZone, listRecords });
  const result = await planDomainDns({ hostname, requirements: [{ ...siteRequirement, caa: { issuer: 'ca.test' } }] }, f.ports);
  expect(result.blockers).toEqual([]);
  expect(result.plan).toMatchObject({ inventory: 'complete', changes: [{ op: 'create', after: { type: 'A', name: hostname, values: ['192.0.2.18'] } }] });
  expect(findZone.mock.calls).toEqual([[f.deps.context, { hostname }], [f.deps.context, { hostname: 'example.test' }]]);
  expect(listRecords).toHaveBeenCalledExactlyOnceWith(f.deps.context, { zoneRef: 'managed-zone', names: [hostname] });
});

test.each(['zone-unknown', 'zone-thrown', 'records-unknown', 'records-thrown', 'records-partial'] as const)(
  'an unread CAA ancestor blocks writes instead of becoming an empty restriction: %s', async failure => {
    const findZone = vi.fn<DnsProvider['findZone']>(async (_context, input) => {
      if (input.hostname === hostname) return providerOk({ value: { zone: hostname, ref: 'managed-zone' } });
      if (failure === 'zone-thrown') throw new Error('zone transport failed');
      return failure === 'zone-unknown' ? providerUnknown({ code: 'provider_unavailable', message: 'Unread zone' })
        : providerOk({ value: { zone: 'example.test', ref: 'parent-zone' } });
    });
    const listRecords = vi.fn<DnsProvider['listRecords']>(async (_context, input) => {
      if (input.zoneRef === 'managed-zone') return providerOk({ value: { records: [], inventory: 'complete' } });
      if (failure === 'records-thrown') throw new Error('record transport failed');
      return failure === 'records-partial' ? providerOk({ value: { records: [], inventory: 'partial' } })
        : providerUnknown({ code: 'provider_unavailable', message: 'Unread records' });
    });
    const f = await managedFixture({ findZone, listRecords });
    const result = await planDomainDns({ hostname, requirements: [{ ...siteRequirement, caa: { issuer: 'ca.test' } }] }, f.ports);
    expect(result.plan.inventory).toBe(failure === 'records-partial' ? 'partial' : 'unknown');
    expect(result.plan.changes).toEqual([]);
    expect(result.blockers.map(blocker => blocker.code)).toContain('inventory_incomplete');
    expect(findZone.mock.calls).toEqual([[f.deps.context, { hostname }], [f.deps.context, { hostname: 'example.test' }]]);
    expect(listRecords.mock.calls).toEqual([
      [f.deps.context, { zoneRef: 'managed-zone', names: [hostname] }],
      ...(!failure.startsWith('zone-') ? [[f.deps.context, { zoneRef: 'parent-zone', names: ['example.test'] }]] : []),
    ]);
  });

test('CAA inside the target zone uses its opaque zone reference and excludes unrelated record types', async () => {
  const child = `*.api.${hostname}`;
  const findZone = vi.fn<DnsProvider['findZone']>(async (_context, input) => providerOk({ value: input.hostname === 'example.test' ? null : { zone: hostname, ref: 'managed-zone' } }));
  const listRecords = vi.fn<DnsProvider['listRecords']>(async (_context, input) => providerOk({ value: {
    records: input.names[0] === `api.${hostname}` ? [
      { type: 'CAA', name: `api.${hostname}`, ttl: 300, values: [{ flags: 0, tag: 'issue', value: 'other-ca.test' }] },
      { type: 'TXT', name: `api.${hostname}`, ttl: 300, values: ['not a CAA restriction'] },
    ] : [], inventory: 'complete',
  } }));
  const f = await managedFixture({ findZone, listRecords });
  const result = await planDomainDns({ hostname, requirements: [{ ...siteRequirement, caa: { issuer: 'expected-ca.test' }, records: [{ type: 'A', name: child, value: '192.0.2.18' }] }] }, f.ports);
  expect(result.plan.inventory).toBe('complete');
  expect(result.blockers).toContainEqual(expect.objectContaining({ code: 'caa_excludes_issuer', name: child }));
  expect(result.plan.preserved).toEqual([{ type: 'CAA', name: `api.${hostname}`, ttl: 300, values: [{ flags: 0, tag: 'issue', value: 'other-ca.test' }] }]);
  expect(listRecords.mock.calls).toEqual([
    [f.deps.context, { zoneRef: 'managed-zone', names: [child] }],
    [f.deps.context, { zoneRef: 'managed-zone', names: [hostname] }],
    [f.deps.context, { zoneRef: 'managed-zone', names: [`api.${hostname}`] }],
  ]);
});

test('a failed primary inventory read cannot produce DNS mutations', async () => {
  const findZone = vi.fn<DnsProvider['findZone']>().mockResolvedValue(providerOk({ value: { zone: hostname, ref: 'managed-zone' } }));
  const listRecords = vi.fn<DnsProvider['listRecords']>().mockRejectedValue(new Error('provider offline'));
  const f = await managedFixture({ findZone, listRecords });
  const result = await planDomainDns(request, f.ports);
  expect(result.plan).toMatchObject({ inventory: 'unknown', changes: [] });
  expect(result.blockers.map(blocker => blocker.code)).toContain('inventory_incomplete');
  expect(listRecords).toHaveBeenCalledExactlyOnceWith(f.deps.context, { zoneRef: 'managed-zone', names: [hostname] });
});
