import { expect, test, vi } from 'vitest';
import { createApprovalHandler } from '@jini-ai/core';
import { providerOk, providerRejected } from '@jini-ai/core/provider-registry';
import { contributeDomainDnsAndChangeTools } from '../dns-tools.js';
import { buildNameserverRegistrations } from '../nameserver-tools.js';
import type { DnsChangeToolDeps } from '../tool-deps.js';
import { ctx, fakeResolver } from '../../__tests__/fakes.js';
import { dnsFixture, publicNames, runTool } from './site-dns.fixture.js';

const domain = 'example.test';
const before = ['old1.example.net', 'old2.example.net'];
const after = ['new1.example.net', 'new2.example.net'];
const input = { domain, nameservers: after };

/** A registrar held in memory; the parent zone publishes whatever it holds. */
function fixture(options: { connected?: boolean; answer?: boolean; reject?: boolean } = {}) {
  let current = before;
  const setNameservers = vi.fn(async (_ctx: unknown, required: { nameservers: readonly string[] }) => {
    if (options.reject) return providerRejected({ code: 'forbidden', message: 'locked at the registrar' });
    current = [...required.nameservers];
    return providerOk({ value: null });
  });
  const registrar = { id: 'fake', label: 'Fake registrar', getNameservers: async () => providerOk({ value: current }), setNameservers };
  const cards: unknown[] = [];
  const approvalToolHandler: NonNullable<DnsChangeToolDeps['approvalToolHandler']> = steps => createApprovalHandler({
    prepare: steps.prepare, run: steps.run,
    describe: async ({ ctx, prepared }) => ({ ask: true, description: await steps.describe({ ctx, prepared }) }),
    askHuman: async ({ description }) => { cards.push(description); return options.answer === false ? { confirmed: false, reason: 'declined' } : { confirmed: true }; },
    notConfirmed: () => ({ changed: false, cancelled: true }),
  });
  const resolver = fakeResolver({ ns: {} });
  resolver.queryNs = async () => providerOk({ value: current });
  const { deps } = dnsFixture();
  const registrations = buildNameserverRegistrations({ ...deps, resolver, publicNames, approvalToolHandler,
    ...(options.connected === false ? {} : { registrarFor: async () => ({ registrar, context: ctx }) }) }, { surfaces: {} as never });
  return { registrations, setNameservers, cards, run: (value: unknown = input) => runTool(registrations, 'dns_replace_nameservers', value) };
}

test('shows the exact before and after, applies on approval and verifies the delegation', async () => {
  const f = fixture();
  expect(await f.run()).toMatchObject({ changed: true, status: 'applied', before, after, delegation: { state: 'delegated', nameservers: after } });
  expect(f.cards).toMatchObject([{ details: [{ value: 'Fake registrar' }, { value: before.join(', ') }, { value: after.join(', ') }] }]);
  expect(f.setNameservers).toHaveBeenCalledOnce();
});

test('a declined card and a registrar refusal change nothing', async () => {
  const declined = fixture({ answer: false });
  expect(await declined.run()).toMatchObject({ changed: false, cancelled: true });
  expect(declined.setNameservers).not.toHaveBeenCalled();
  expect(await fixture({ reject: true }).run()).toMatchObject({ changed: false, status: 'rejected', message: 'locked at the registrar' });
});

test('a registrar without an adapter gets manual steps and no card; an identical set writes nothing', async () => {
  const unsupported = fixture({ connected: false });
  expect(await unsupported.run()).toMatchObject({ changed: false, status: 'not_supported', before, after,
    steps: { notes: [expect.stringContaining(after.join(', ')), expect.any(String)], rows: expect.arrayContaining([expect.objectContaining({ action: 'add', type: 'NS', value: after[0] })]) } });
  const same = fixture();
  expect(await same.run({ domain, nameservers: before })).toMatchObject({ changed: false, status: 'unchanged' });
  expect([unsupported.cards, same.cards]).toEqual([[], []]);
});

test('is contributed with the other domain DNS tools', () => {
  const { deps } = dnsFixture();
  const contributor = contributeDomainDnsAndChangeTools({ createDeps: () => ({ ...deps, publicNames, createChecks: () => { throw new Error('unused'); } }), createDnsDeps: () => deps });
  expect(contributor.build({}, {}).map(row => row.descriptor.id)).toContain('dns_replace_nameservers');
});
