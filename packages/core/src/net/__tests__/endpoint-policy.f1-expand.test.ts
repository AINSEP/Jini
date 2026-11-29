import { describe, expect, it } from 'vitest';
import { classifyAddressLiteral, expandIpv6 } from '../index.js';

// F1 fix wave (Stryker L1 §4 net/endpoint-policy.ts:68 `fill<1`, :78 dotted-tail regex anchors,
// :83 octet validation): each case breaks exactly one rule of the IPv6/embedded-IPv4 grammar.
describe('expandIpv6 — grammar edges', () => {
  it.each<[string, number[] | null]>([
    // `::` standing for exactly ONE zero group is legal (fill === 1).
    ['1:2:3::5:6:7:8', [1, 2, 3, 0, 5, 6, 7, 8]],
    ['::2:3:4:5:6:7:8', [0, 2, 3, 4, 5, 6, 7, 8]],
    ['1:2:3:4:5:6:7::', [1, 2, 3, 4, 5, 6, 7, 0]],
    // `::` with eight explicit groups leaves nothing to fill (fill === 0) → invalid.
    ['1:2:3:4::5:6:7:8', null],
    ['1::2::3', null],
    ['1:2:3:4:5:6:7', null],
    ['1:2:3:4:5:6:7:8:9', null],
    ['12345::1', null],
    ['g::1', null],
    // embedded dotted IPv4 tail
    ['::ffff:1.2.3.4', [0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]],
    ['::ffff:255.255.255.255', [0, 0, 0, 0, 0, 0xffff, 0xffff, 0xffff]],
    ['::ffff:1.2.3.256', null],
    ['::ffff:256.1.1.1', null],
    ['::ffff:1.2.3.4.5', null],
    ['::ffff:1.2.3.4x', null],
    ['::ffff:x1.2.3.4', null],
    ['::ffff:1.2.3', null],
    ['::ffff:1.2.3.1234', null],
    // zone id is ignored; case is folded
    ['FE80::1%eth0', [0xfe80, 0, 0, 0, 0, 0, 0, 1]],
    ['no-colon', null],
  ])('%s → %j', (address, expected) => {
    expect(expandIpv6({ address })).toEqual(expected);
  });
});

describe('classifyAddressLiteral — embedded IPv4 cannot be smuggled past the classifier', () => {
  it.each<[string, string | null]>([
    ['::ffff:127.0.0.1', 'loopback'],
    ['::ffff:7f00:1', 'loopback'],
    ['::ffff:10.0.0.1', 'private'],
    ['::ffff:169.254.169.254', 'link-local'],
    ['::ffff:8.8.8.8', 'public'],
    ['::ffff:127.0.0.1.5', null],
    ['::ffff:127.0.0.256', null],
  ])('%s → %s', (address, expected) => {
    expect(classifyAddressLiteral({ address })).toBe(expected);
  });
});

it('reads a 6to4 address from its tunnel prefix rather than its unrelated final groups', () => {
  // 2002:0808:0808 encodes a public IPv4 address, while 2002:c0a8:0101 encodes a private one.
  expect(classifyAddressLiteral({ address: '2002:0808:0808::1' })).toBe('public');
  expect(classifyAddressLiteral({ address: '2002:c0a8:0101::1' })).toBe('private');
});

it('classifies Teredo and local-use NAT64 prefixes as reserved, since their IPv4 target is not fixed', () => {
  expect(classifyAddressLiteral({ address: '2001:0:4136:e378:8000:63bf:3fff:fdd2' })).toBe('reserved');
  expect(classifyAddressLiteral({ address: '64:ff9b:1::a00:1' })).toBe('reserved');
  // One group off either prefix is ordinary global unicast.
  expect(classifyAddressLiteral({ address: '2001:1::1' })).toBe('public');
  expect(classifyAddressLiteral({ address: '64:ff9b:2::a00:1' })).toBe('public');
});
