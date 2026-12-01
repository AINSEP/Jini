import { describe, expect, it } from 'vitest';
import { createCredentialCardsContribution } from '../../../connect/credential-cards.js';
import { parsePluginCredentialCards, parseCredentialCardUsedFor } from '../../credential-card-metadata.js';

const card = { target: 'example', label: 'Example key', category: 'hosting', baseUrl: 'https://api.example.com', title: 'Connect Example', intro: 'Publish this site.', keyHint: 'Grant deployment access.' };
const raw = (credentialCards: unknown, namespace = 'jini') => JSON.stringify({ extensions: { [namespace]: { credentialCards } } });

it.each([
  { fields: null },
  { fields: {} },
  { fields: Array.from({ length: 17 }, () => ({ name: 'username', label: 'Account' })) },
])('refuses malformed or oversized public-field collections %j', patch => {
  expect(parsePluginCredentialCards({ raw: raw([{ ...card, ...patch }]) }))
    .toEqual({ ok: false, reason: 'fields must be an array of at most 16 non-secret fields' });
});

it.each([null, [], 'card', 42].map(invalid => ({ invalid })))('refuses a non-object card without dropping valid siblings: %j', ({ invalid }) => {
  expect(parsePluginCredentialCards({ raw: raw([card, invalid]) }))
    .toEqual({ ok: false, reason: 'credential card must be an object' });
});

it.each([null, 'https://extra.example', Array.from({ length: 9 }, (_, i) => `https://extra${i}.example`)].map(additionalHosts => ({ additionalHosts })))(
  'refuses malformed or oversized additional-origin collections %j', ({ additionalHosts }) => {
    expect(parsePluginCredentialCards({ raw: raw([{ ...card, additionalHosts }]) }))
      .toEqual({ ok: false, reason: 'additionalHosts must be at most eight HTTPS origins' });
  },
);

it.each(['../escape', 'Uppercase', 'bad target', 'a'.repeat(101)])('refuses an invalid card target %s', target => {
  expect(parsePluginCredentialCards({ raw: raw([{ ...card, target }]) }))
    .toEqual({ ok: false, reason: 'invalid card target' });
});

it('accepts eight declared origins and the longest permitted target without truncation', () => {
  const target = 'a'.repeat(100);
  const additionalHosts = Array.from({ length: 8 }, (_, i) => `https://extra${i}.example`);
  expect(parsePluginCredentialCards({ raw: raw([{ ...card, target, additionalHosts }]) })).toEqual({
    ok: true, descriptors: [{ providerId: target, category: 'hosting', baseUrl: 'https://api.example.com',
      label: 'Example key', title: 'Connect Example', intro: 'Publish this site.',
      keyHint: 'Grant deployment access.', additionalHosts }],
  });
});

describe('portable credential card metadata', () => {
  it('normalizes portable declarations and preserves reviewed destinations and bounded copy', () => {
    const result = parsePluginCredentialCards({ raw: raw([{ ...card, ownedApiLabel: card.label, usedFor: [' Publish '], fields: [{ name: 'username', label: 'Account', required: true }], additionalHosts: ['https://other.example.com'], probeUrl: 'https://api.example.com/check' }]) });
    expect(result).toEqual({ ok: true, descriptors: [{ providerId: 'example', label: card.label, ownedApiLabel: card.label, category: card.category, baseUrl: card.baseUrl, title: card.title, intro: card.intro, keyHint: card.keyHint, usedFor: ['Publish'], fields: [{ name: 'username', label: 'Account', required: true }], additionalHosts: ['https://other.example.com'], probeUrl: 'https://api.example.com/check' }] });
  });

  it('retains legacy declarations with a visible warning while portable keys take precedence', () => {
    const warnings: string[] = [];
    const legacy = parsePluginCredentialCards({ raw: raw([card], 'tovu') }, { legacyIdentity: { namespace: 'tovu', warning: 'Legacy extensions.tovu uses extensions.jini.' }, onWarning: warning => warnings.push(warning) });
    expect(legacy.ok && legacy.descriptors[0]?.providerId).toBe('example');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/extensions\.tovu.*extensions\.jini/);
    const both = JSON.stringify({ extensions: { jini: { credentialCards: [] }, tovu: { credentialCards: [card] } } });
    expect(parsePluginCredentialCards({ raw: both }, { onWarning: () => undefined })).toEqual({ ok: true, descriptors: [] });
    expect(parsePluginCredentialCards({ raw: '{}' })).toEqual({ ok: true, descriptors: [] });
  });

  it('refuses the whole batch for duplicate targets and unsafe or malformed metadata', () => {
    const invalid = [
      [card, card], [{ ...card, baseUrl: 'http://plain.example' }], [{ ...card, helpUrl: 'javascript:alert(1)' }],
      [{ ...card, fields: [{ name: 'token', label: 'Token' }] }], [{ ...card, fields: [{ name: 'username', label: 'User', secret: true }] }],
      [{ ...card, fields: [{ name: 'username', label: 'User' }, { name: 'username', label: 'Again' }] }],
      [{ ...card, additionalHosts: ['https://user:password@example.com'] }], [{ ...card, additionalHosts: ['https://example.com/path'] }],
      [{ ...card, probeUrl: 'https://other.example.com/check' }], [{ ...card, ownedApiLabel: 'Other' }],
      [{ ...card, category: 'invalid' }], [{ ...card, saveKind: 'unknown' }], [{ ...card, saveTarget: '../other' }],
      [{ ...card, saveKind: 'oauth', fields: [{ name: 'username', label: 'User' }] }],
      [{ ...card, fields: [{ name: 'accountId', label: 'Account' }] }],
      Array(33).fill(card), {}, null,
    ];
    for (const declarations of invalid) expect(parsePluginCredentialCards({ raw: raw(declarations) }).ok, JSON.stringify(declarations)).toBe(false);
    for (const malformed of ['{', 'null', '[]']) expect(parsePluginCredentialCards({ raw: malformed }).ok).toBe(false);
  });

  it('supports domain-owned and dynamic-origin cards without accepting undeclared form authority', () => {
    const dynamic = parsePluginCredentialCards({ raw: raw([{ ...card, baseUrl: undefined, fields: [{ name: 'baseUrl', label: 'Server', required: true }] }]) });
    expect(dynamic.ok && dynamic.descriptors[0]?.baseUrl).toBe('');
    const provider = parsePluginCredentialCards({ raw: raw([{ ...card, baseUrl: undefined, saveKind: 'provider-settings', saveTarget: 'provider', permissions: 'Connect' }]) });
    expect(provider.ok && provider.descriptors[0]?.saveTarget).toBe('provider');
    expect(parsePluginCredentialCards({ raw: raw([{ ...card, saveKind: 'provider-settings', saveTarget: 'provider' }]) }).ok).toBe(false);
    for (const saveKind of ['publish-host', 'source-control', 'agent-plugin-token', 'oauth']) {
      const parsed = parsePluginCredentialCards({ raw: raw([{ ...card, saveKind }]) });
      expect(parsed.ok && parsed.descriptors[0]?.saveKind).toBe(saveKind);
    }
  });

  it('bounds purpose text and trims without silently truncating', () => {
    expect(parseCredentialCardUsedFor({ value: undefined })).toBeUndefined();
    expect(parseCredentialCardUsedFor({ value: [' purpose '] })).toEqual(['purpose']);
    for (const value of [null, 'purpose', [7], [''], ['x'.repeat(121)], Array(9).fill('purpose')]) {
      expect(() => parseCredentialCardUsedFor({ value })).toThrow(/usedFor/);
    }
  });
});

it('legacy-only manifest produces the same capability decisions before and after boot', () => {
  const legacyIdentity = { namespace: 'alpha', warning: 'Alpha legacy' };
  const input = { raw: raw([card], 'alpha') };
  const warnings: string[] = [];
  const parsed = parsePluginCredentialCards(input, { legacyIdentity, onWarning: warning => warnings.push(warning) });
  expect(parsed.ok && parsed.descriptors[0]?.providerId).toBe('example');
  expect(warnings).toEqual(['Alpha legacy']);
  expect(createCredentialCardsContribution({ legacyIdentity }).parse(input)).toEqual(parsed);
  expect(createCredentialCardsContribution({}).parse(input)).toEqual({ ok: true, descriptors: [] });
});

it('refuses a domain-owned card that tries to reuse an API probe', () => {
  expect(parsePluginCredentialCards({ raw: raw([{ ...card, saveKind: 'source-control', probeUrl: 'https://api.example.com/check' }]) }))
    .toEqual({ ok: false, reason: 'probeUrl requires an API card with a same-origin declared baseUrl' });
});

it('preserves explicit optional field copy and never forwards unknown declaration fields', () => {
  const parsed = parsePluginCredentialCards({ raw: raw([{
    ...card, helpLabel: ' Open guide ', helpUrl: 'https://api.example.com/key-guide',
    fields: [{ name: 'username', label: 'Account', hint: ' Provider login ', required: false }],
    internal: 'must not become form metadata',
  }]) });
  expect(parsed).toEqual({ ok: true, descriptors: [{
    providerId: 'example', label: card.label, category: card.category, baseUrl: card.baseUrl,
    title: card.title, intro: card.intro, keyHint: card.keyHint, helpUrl: 'https://api.example.com/key-guide', helpLabel: 'Open guide',
    fields: [{ name: 'username', label: 'Account', hint: 'Provider login', required: false }],
  }] });
});

it.each([
  [{ ...card, fields: [{ name: '1account', label: 'Account' }] }, 'invalid or duplicate non-secret field name'],
  [{ ...card, fields: [{ name: 'username', label: 'Account', required: 'yes' }] }, 'field.required must be boolean'],
  [{ ...card, baseUrl: undefined, fields: [{ name: 'baseUrl', label: 'URL', required: false }] }, 'baseUrl or a required baseUrl field is required'],
  [{ ...card, baseUrl: undefined, fields: [{ name: 'baseUrl', label: 'URL', required: true }], probeUrl: 'https://api.example.com/check' }, 'probeUrl requires an API card with a same-origin declared baseUrl'],
  [{ ...card, additionalHosts: [null] }, 'additionalHosts must be non-empty text (at most 2000 characters)'],
  [{ ...card, saveKind: 'provider-settings', baseUrl: undefined }, 'provider-settings cards need a saveTarget and no baseUrl'],
] as const)('rejects independently invalid card metadata %j', (declaration, reason) => {
  expect(parsePluginCredentialCards({ raw: raw([declaration]) })).toEqual({ ok: false, reason });
});

it('returns a fixed refusal even when the warning sink throws a non-Error value', () => {
  expect(parsePluginCredentialCards({ raw: '{' }, { onWarning: () => { throw 'sink unavailable'; } }))
    .toEqual({ ok: false, reason: 'the plugin manifest is not valid JSON' });
});

it('refuses a non-Error compatibility warning failure without exposing the thrown value', () => {
  const legacyIdentity = { namespace: 'alpha', warning: 'Legacy card declaration' };
  expect(parsePluginCredentialCards({ raw: raw([card], 'alpha') }, { legacyIdentity, onWarning: () => { throw 'private diagnostic'; } }))
    .toEqual({ ok: false, reason: 'invalid credential cards' });
});

it.each(['https://:secret@api.example.com/help', 'https://@api.example.com/help'])('refuses password-only or empty userinfo in credential-card help links %s', helpUrl => {
  expect(parsePluginCredentialCards({ raw: raw([{ ...card, helpUrl }]) }))
    .toEqual({ ok: false, reason: 'helpUrl must be an HTTPS URL without credentials' });
});

it('rejects a non-object public field independently of field names and secret flags', () => {
  expect(parsePluginCredentialCards({ raw: raw([{ ...card, fields: [null] }]) }))
    .toEqual({ ok: false, reason: 'extra fields must be non-secret' });
});
