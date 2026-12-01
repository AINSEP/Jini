import { parseMailProviderSetupProperty } from "@jini-ai/platform/mail";
import { describe, expect, it } from 'vitest';
import { asMailAdapterModule, parseMailAdaptersFile } from '../index.js';

const v1 = { id: 'relay', label: 'Relay', module: 'mail/relay.mjs', credentialLabel: 'Relay key' };
const v2 = { id: 'relay', label: 'Relay', module: 'mail/relay.mjs', credentialKeys: ['token'], feedback: false };
const file = (schemaVersion: number, adapters: unknown) => JSON.stringify({ schemaVersion, adapters });

describe('parseMailAdaptersFile', () => {
  it('parses v1 entries and refuses a bad id, module or label', () => {
    expect(parseMailAdaptersFile({ parseSetup: parseMailProviderSetupProperty, raw: file(1, [v1]) })).toEqual({ ok: true, descriptors: [v1] });
    expect(parseMailAdaptersFile({ parseSetup: parseMailProviderSetupProperty, raw: file(1, [{ ...v1, module: '/x.mjs' }]) })).toEqual({ ok: false, reason: 'adapters[0].module must be a relative path ending in .mjs' });
    expect(parseMailAdaptersFile({ parseSetup: parseMailProviderSetupProperty, raw: file(1, [{ ...v1, credentialLabel: '' }]) })).toEqual({ ok: false, reason: 'adapters[0].credentialLabel must be a non-empty string' });
    expect(parseMailAdaptersFile({ parseSetup: parseMailProviderSetupProperty, raw: file(3, []) })).toEqual({ ok: false, reason: 'schemaVersion must be 1 or 2' });
  });

  it('gives a v2 entry without a label the neutral default, or the host label when one is supplied', () => {
    const neutral = parseMailAdaptersFile({ parseSetup: parseMailProviderSetupProperty, raw: file(2, [v2]) });
    expect(neutral.ok && neutral.descriptors[0]?.credentialLabel).toBe('Mail — Relay API');
    const hosted = parseMailAdaptersFile({ parseSetup: parseMailProviderSetupProperty, raw: file(2, [v2]) }, { defaultCredentialLabel: ({ label }) => `Host — ${label}` });
    expect(hosted.ok && hosted.descriptors[0]?.credentialLabel).toBe('Host — Relay');
    const explicit = parseMailAdaptersFile({ parseSetup: parseMailProviderSetupProperty, raw: file(2, [{ ...v2, credentialLabel: 'Own key' }]) }, { defaultCredentialLabel: () => 'unused' });
    expect(explicit.ok && explicit.descriptors[0]?.credentialLabel).toBe('Own key');
  });

  it('keeps a bad optional key card as a note and refuses a bad feedback flag', () => {
    const parsed = parseMailAdaptersFile({ parseSetup: parseMailProviderSetupProperty, raw: file(2, [{ ...v2, credentialCard: { title: 'Key', baseUrl: 'http://x' } }]) });
    expect(parsed.ok && parsed.descriptors[0]?.credentialCardRefusal).toBe('adapters[0].credentialCard.baseUrl must be an https URL');
    expect(parseMailAdaptersFile({ parseSetup: parseMailProviderSetupProperty, raw: file(2, [{ ...v2, feedback: 'yes' }]) })).toEqual({ ok: false, reason: 'adapters[0].feedback must be true or false' });
  });
});

describe('asMailAdapterModule', () => {
  it('needs create()', () => {
    const module = { create: () => ({}) };
    expect(asMailAdapterModule({ exported: module })).toBe(module);
    expect(asMailAdapterModule({ exported: { send: () => ({}) } })).toBe('its module has no create() function');
  });
});

describe('mail descriptor validation boundaries', () => {
  it.each([1, 2])('refuses nonstring and invalid provider ids in schema %i', version => {
    for (const id of [42, 'bad-id']) {
      expect(parseMailAdaptersFile({ raw: file(version, [{ ...(version === 1 ? v1 : v2), id }]), parseSetup: parseMailProviderSetupProperty }))
        .toEqual({ ok: false, reason: 'adapters[0].id must match ^[a-z][a-z0-9_]{0,63}$' });
    }
  });

  it('refuses duplicate ids at the second declaration', () => {
    expect(parseMailAdaptersFile({ raw: file(1, [v1, { ...v1, label: 'Another relay' }]) }))
      .toEqual({ ok: false, reason: "adapters[1].id 'relay' is declared twice" });
  });

  it.each([1, 2])('refuses a non-object entry in schema %i', version => {
    expect(parseMailAdaptersFile({ raw: file(version, [null]), parseSetup: parseMailProviderSetupProperty }))
      .toEqual({ ok: false, reason: 'adapters[0] must be an object' });
  });

  it.each([
    ['label', ' ', 'label must be a non-empty string'],
    ['label', 'x'.repeat(101), 'label must be a non-empty string'],
    ['module', 42, 'module must be a relative path ending in .mjs'],
    ['module', 'relay.js', 'module must be a relative path ending in .mjs'],
    ['credentialLabel', 42, 'credentialLabel must be a non-empty string'],
  ])('refuses invalid v1 %s = %j', (key, value, reason) => {
    expect(parseMailAdaptersFile({ raw: file(1, [{ ...v1, [key]: value }]) }))
      .toEqual({ ok: false, reason: `adapters[0].${reason}` });
  });

  it.each([null, 'token', ['token', ''], ['token', 42]])('refuses malformed credential keys %j before setup validation', credentialKeys => {
    expect(parseMailAdaptersFile({ raw: file(2, [{ ...v2, credentialKeys }]), parseSetup: () => { throw new Error('invalid keys reached setup'); } }))
      .toEqual({ ok: false, reason: 'adapters[0].credentialKeys must be an array of field names' });
  });

  it('refuses a malformed v2 base descriptor before considering setup', () => {
    expect(parseMailAdaptersFile({ raw: file(2, [{ ...v2, label: null }]), parseSetup: parseMailProviderSetupProperty }))
      .toEqual({ ok: false, reason: 'adapters[0].label must be a non-empty string' });
  });

  it('drops a non-object optional card while retaining the complete adapter', () => {
    expect(parseMailAdaptersFile({ raw: file(2, [{ ...v2, credentialCard: [] }]), parseSetup: () => ({}) }))
      .toEqual({ ok: true, descriptors: [{ ...v2, schemaVersion: 2, credentialLabel: 'Mail — Relay API', credentialCardRefusal: 'adapters[0].credentialCard must be an object' }] });
  });

  it('drops a card missing its required title while retaining the adapter', () => {
    expect(parseMailAdaptersFile({ raw: file(2, [{ ...v2, credentialCard: { baseUrl: 'https://relay.example' } }]), parseSetup: () => ({}) }))
      .toEqual({ ok: true, descriptors: [{ ...v2, schemaVersion: 2, credentialLabel: 'Mail — Relay API', credentialCardRefusal: 'adapters[0].credentialCard.title must be a non-empty string' }] });
  });
});

describe('optional credential-card copy', () => {
  const card = {
    title: 'Relay key', baseUrl: 'https://relay.example/v1', intro: 'Create the key in Relay.',
    helpUrl: 'https://relay.example/keys', helpLabel: 'Open Relay', keyHint: 'Use a mail-only key',
    usedFor: ['Sending confirmations', 'Sending receipts'],
  };

  it('keeps valid copy and its order while dropping fields that are not part of the declared card', () => {
    const result = parseMailAdaptersFile({
      raw: file(2, [{ ...v2, credentialCard: { ...card, ignored: 'not a card field' } }]),
      parseSetup: parseMailProviderSetupProperty,
    });
    expect(result.ok && result.descriptors[0]?.credentialCard).toEqual(card);
  });

  it.each([
    [{ ...card, intro: ' ' }, 'intro must be a non-empty string'],
    [{ ...card, helpUrl: 'not a URL' }, 'helpUrl must be an https URL'],
    [{ ...card, helpUrl: 'https://relay.example/' + 'a'.repeat(500) }, 'helpUrl must be an https URL'],
    [{ ...card, usedFor: ['   '] }, 'usedFor must be an array of at most 8 non-empty strings (at most 120 characters each)'],
  ] as const)('drops invalid optional copy %j without dropping the adapter', (credentialCard, reason) => {
    const result = parseMailAdaptersFile({ raw: file(2, [{ ...v2, credentialCard }]), parseSetup: parseMailProviderSetupProperty });
    expect(result).toMatchObject({ ok: true, descriptors: [{
      id: 'relay', credentialCardRefusal: 'adapters[0].credentialCard.' + reason,
    }] });
    expect(result.ok && result.descriptors[0]).not.toHaveProperty('credentialCard');
  });

  it('labels malformed JSON separately from an unsupported descriptor schema', () => {
    expect(parseMailAdaptersFile({ raw: '{' })).toEqual({ ok: false, reason: 'not valid JSON' });
    expect(parseMailAdaptersFile({ raw: file(2, { relay: v2 }) })).toEqual({ ok: false, reason: 'adapters must be an array' });
  });
});
