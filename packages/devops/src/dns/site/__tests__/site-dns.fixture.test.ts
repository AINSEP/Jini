import { expect, it } from 'vitest';
import { DomainDnsInputError } from '@jini-ai/core/net/public-dns-vocabulary';
import { publicNames, runTool } from './site-dns.fixture.js';

it('fixture dispatch names the missing registration instead of executing another tool', () => {
  expect(() => runTool([], 'dns_missing', {})).toThrow(new Error('missing registered tool dns_missing'));
});

it.each([undefined, null, 17, '', 'owner/name', 'owner name'])('fixture DNS-owner validation refuses %j with the caller prefix', value => {
  expect(() => publicNames.readPublicDnsName({ value, errorPrefix: 'dns_update' })).toThrow(
    new DomainDnsInputError({ message: 'dns_update: expected a DNS owner' }),
  );
});

it('fixture DNS-owner validation retains service underscores and normalizes case and the terminal dot', () => {
  expect(publicNames.readPublicDnsName({ value: '_ACME-Challenge.Example.TEST.', errorPrefix: 'dns_update' })).toBe('_acme-challenge.example.test');
});
