import { describe, expect, it } from 'vitest';
import { asDeployTargetModule, parseDeployTargetsFile } from '../index.js';

const file = (targets: unknown) => JSON.stringify({ schemaVersion: 1, targets });

describe('parseDeployTargetsFile', () => {
  it('parses a target with config, env, credential, project-name copy and i18n', () => {
    const result = parseDeployTargetsFile({ raw: file([{
      id: 'static-host', label: 'Static host', module: 'targets/static-host.mjs',
      config: [{ name: 'bucket', label: 'Bucket', required: true, help: 'Where files go' }],
      projectName: { label: 'Site name' },
      env: { tokenVars: ['HOST_TOKEN'], fields: { accountId: 'HOST_ACCOUNT' } },
      credential: { vendorId: 'static-host', tokenPageUrl: 'https://host.example/tokens', fields: [{ name: 'token', label: 'Token', required: true, secret: true }, { name: 'accountId', label: 'Account', required: true }] },
      i18n: { es: { 'Static host': 'Alojamiento estático' } },
    }]) });
    expect(result).toEqual({ ok: true, descriptors: [{
      id: 'static-host', label: 'Static host', module: 'targets/static-host.mjs',
      configFields: [{ name: 'bucket', label: 'Bucket', required: true, help: 'Where files go' }],
      projectName: { label: 'Site name' },
      env: { tokenVars: ['HOST_TOKEN'], fields: { accountId: 'HOST_ACCOUNT' } },
      credential: { vendorId: 'static-host', tokenPageUrl: 'https://host.example/tokens', tokenField: 'token', fields: [{ name: 'token', label: 'Token', required: true, secret: true }, { name: 'accountId', label: 'Account', required: true }] },
      i18n: { es: { 'Static host': 'Alojamiento estático' } },
    }] });
  });

  it('refuses invalid JSON, a wrong schema, duplicates, secret config and a bad i18n block, naming the cause', () => {
    const entry = { id: 'a', label: 'A', module: 'a.mjs' };
    expect(parseDeployTargetsFile({ raw: '{' })).toEqual({ ok: false, reason: 'not valid JSON' });
    expect(parseDeployTargetsFile({ raw: JSON.stringify({ schemaVersion: 2, targets: [] }) })).toEqual({ ok: false, reason: 'schemaVersion must be 1' });
    expect(parseDeployTargetsFile({ raw: file([entry, entry]) })).toEqual({ ok: false, reason: "targets[1].id 'a' is declared twice" });
    expect(parseDeployTargetsFile({ raw: file([{ ...entry, module: '/abs/a.mjs' }]) })).toEqual({ ok: false, reason: 'targets[0].module must be a relative path ending in .mjs' });
    expect(parseDeployTargetsFile({ raw: file([{ ...entry, config: [{ name: 'key', label: 'Key', secret: true }] }]) }))
      .toEqual({ ok: false, reason: 'targets[0].config[0] is marked secret; config is passed in the clear, so declare it under credential.fields' });
    expect(parseDeployTargetsFile({ raw: file([{ ...entry, i18n: { 'NOT A LOCALE': {} } }]) })).toEqual({ ok: false, reason: "targets[0].i18n has an invalid locale 'NOT A LOCALE'" });
  });
});

describe('asDeployTargetModule', () => {
  it('accepts an export with create() and refuses anything else', () => {
    const module = { create: () => ({}) };
    expect(asDeployTargetModule({ exported: module })).toBe(module);
    expect(asDeployTargetModule({ exported: {} })).toBe('its module has no create() function');
    expect(asDeployTargetModule({ exported: [] })).toBe('its module has no create() function');
  });
});

describe('descriptor guidance validation', () => {
  const host = { id: 'host', label: 'Static host', module: 'host.mjs' };
  const credential = { vendorId: 'vendor', fields: [{ name: 'token', label: 'Token', required: true }] };

  it('refuses a malformed token link with the exact field path', () => {
    expect(parseDeployTargetsFile({ raw: file([{ ...host, credential: { ...credential, tokenPageUrl: 'https://' } }]) }))
      .toEqual({ ok: false, reason: 'targets[0].credential.tokenPageUrl must be an https URL' });
  });

  it('requires an explicit boolean opt-in for public account labels', () => {
    expect(parseDeployTargetsFile({ raw: file([{ ...host, credential: { ...credential, yieldsAccountLabel: 'true' } }]) }))
      .toEqual({ ok: false, reason: 'targets[0].credential.yieldsAccountLabel must be a boolean' });
    expect(parseDeployTargetsFile({ raw: file([{ ...host, credential: { ...credential, yieldsAccountLabel: true } }]) }))
      .toEqual({ ok: true, descriptors: [{ ...host, configFields: [], credential: { ...credential, tokenField: 'token', yieldsAccountLabel: true } }] });
  });

  it('rejects malformed help before projecting a credential form', () => {
    expect(parseDeployTargetsFile({ raw: file([{ ...host, credential: { ...credential, userHelp: 'x'.repeat(501) } }]) }))
      .toEqual({ ok: false, reason: 'targets[0].credential.userHelp must be a string of at most 500 characters' });
  });

  it('validates common field flags before deployment-only field guidance', () => {
    const parseField = (field: Record<string, unknown>) =>
      parseDeployTargetsFile({ raw: file([{ ...host, credential: { ...credential, fields: [field] } }]) });
    const token = { name: 'token', label: 'Token', required: true, userHelp: 42 };
    expect(parseField({ ...token, secret: 'true' })).toEqual({
      ok: false, reason: 'targets[0].credential.fields[0].secret must be a boolean',
    });
    expect(parseField(token)).toEqual({
      ok: false, reason: 'targets[0].credential.fields[0].userHelp must be a string of at most 500 characters',
    });
    expect(parseField({ ...token, userHelp: undefined, required: false })).toEqual({
      ok: false, reason: "targets[0].credential.tokenField 'token' must name a required field",
    });
  });
});

it('rejects each malformed environment token list without accepting a valid neighbour', () => {
  const host = { id: 'host', label: 'Host', module: 'host.mjs' };
  for (const tokenVars of ['TOKEN', [], Array.from({ length: 17 }, (_, i) => `TOKEN_${i}`), ['FIRST_TOKEN', 'bad-token', 'LAST_TOKEN']]) {
    expect(parseDeployTargetsFile({ raw: file([{ ...host, env: { tokenVars } }]) }))
      .toEqual({ ok: false, reason: 'targets[0].env.tokenVars must be a non-empty array of env var names' });
  }
});

it('rejects invalid environment field names and values independently', () => {
  const host = { id: 'host', label: 'Host', module: 'host.mjs' };
  for (const fields of [[], { 'bad-name': 'HOST_ACCOUNT' }, { account: 'bad-env' }, Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`field${i}`, `VAR_${i}`]))]) {
    expect(parseDeployTargetsFile({ raw: file([{ ...host, env: { tokenVars: ['HOST_TOKEN'], fields } }]) }))
      .toEqual({ ok: false, reason: 'targets[0].env.fields must map field names to env var names' });
  }
});

describe('descriptor input boundaries', () => {
  const host = { id: 'host', label: 'Host', module: 'host.mjs' };
  const field = { name: 'token', label: 'Token', required: true };
  const credential = { vendorId: 'vendor', fields: [field] };

  it.each<[unknown, string]>([
    [null, 'schemaVersion must be 1'],
    [[], 'schemaVersion must be 1'],
    [{ schemaVersion: 1, targets: {} }, 'targets must be an array'],
    [{ schemaVersion: 1, targets: [null] }, 'targets[0] must be an object'],
    [{ schemaVersion: 1, targets: [[]] }, 'targets[0] must be an object'],
  ])('refuses malformed document %j', (document, reason) => {
    expect(parseDeployTargetsFile({ raw: JSON.stringify(document) })).toEqual({ ok: false, reason });
  });

  it.each<[Record<string, unknown>, string]>([
    [{ id: 1 }, 'id must be a lowercase hyphenated id'],
    [{ id: '' }, 'id must be a lowercase hyphenated id'],
    [{ id: 'A' }, 'id must be a lowercase hyphenated id'],
    [{ id: 'a'.repeat(65) }, 'id must be a lowercase hyphenated id'],
    [{ id: '-host' }, 'id must be a lowercase hyphenated id'],
    [{ id: 'host-' }, 'id must be a lowercase hyphenated id'],
    [{ id: 'host--name' }, 'id must be a lowercase hyphenated id'],
    [{ id: 'host\n' }, 'id must be a lowercase hyphenated id'],
    [{ label: 1 }, 'label must be a non-empty string'],
    [{ label: ' ' }, 'label must be a non-empty string'],
    [{ label: 'x'.repeat(101) }, 'label must be a non-empty string'],
    [{ module: 1 }, 'module must be a relative path ending in .mjs'],
    [{ module: 'host.js' }, 'module must be a relative path ending in .mjs'],
    [{ projectName: [] }, 'projectName.label must be a non-empty string'],
    [{ projectName: { label: ' ' } }, 'projectName.label must be a non-empty string'],
    [{ projectName: { label: 'Site', help: false } }, 'projectName.help must be a string of at most 500 characters'],
    [{ projectName: { label: 'Site', help: 'x'.repeat(501) } }, 'projectName.help must be a string of at most 500 characters'],
    [{ config: {} }, 'config must be an array of at most 16 fields'],
    [{ config: Array.from({ length: 17 }, (_, i) => ({ name: `field${i}`, label: 'Field' })) }, 'config must be an array of at most 16 fields'],
    [{ config: [null] }, 'config[0] must be an object'],
    [{ config: [{ ...field, name: 7 }] }, 'config[0].name must be a camelCase identifier'],
    [{ config: [{ ...field, name: 'a'.repeat(65) }] }, 'config[0].name must be a camelCase identifier'],
    [{ config: [{ ...field, name: 'bad-name' }] }, 'config[0].name must be a camelCase identifier'],
    [{ config: [{ ...field, name: 'target' }] }, "config[0].name 'target' is reserved"],
    [{ config: [{ ...field, name: 'projectName' }] }, "config[0].name 'projectName' is reserved"],
    [{ config: [{ ...field, name: 'credentialId' }] }, "config[0].name 'credentialId' is reserved"],
    [{ config: [{ ...field, label: '' }] }, 'config[0].label must be a non-empty string'],
    [{ config: [{ ...field, required: 'yes' }] }, 'config[0].required must be a boolean'],
    [{ config: [{ ...field, secret: 0 }] }, 'config[0].secret must be a boolean'],
    [{ config: [{ ...field, help: 4 }] }, 'config[0].help must be a string of at most 500 characters'],
    [{ config: [{ ...field, help: 'x'.repeat(501) }] }, 'config[0].help must be a string of at most 500 characters'],
    [{ config: [{ ...field, userHelp: false }] }, 'config[0].userHelp must be a string of at most 500 characters'],
    [{ config: [field, { ...field, name: 'other' }, field] }, "config[2].name 'token' is declared twice"],
    [{ env: [] }, 'env must be an object'],
    [{ env: { tokenVars: ['GOOD', 2, 'LAST'] } }, 'env.tokenVars must be a non-empty array of env var names'],
  ])('refuses the single invalid descriptor field %j', (override, suffix) => {
    expect(parseDeployTargetsFile({ raw: file([{ ...host, ...override }]) }))
      .toEqual({ ok: false, reason: `targets[0].${suffix}` });
  });

  it.each<[unknown, string]>([
    [null, 'must be an object'],
    [{ ...credential, vendorId: 7 }, '.vendorId must be a lowercase hyphenated id'],
    [{ ...credential, vendorLabel: '' }, '.vendorLabel must be a non-empty string'],
    [{ ...credential, help: 1 }, '.help must be a string of at most 500 characters'],
    [{ ...credential, tokenPageUrl: 1 }, '.tokenPageUrl must be an https URL'],
    [{ ...credential, tokenPageUrl: 'https://example.test/' + 'x'.repeat(500) }, '.tokenPageUrl must be an https URL'],
    [{ ...credential, tokenPageUrl: 'http://example.test' }, '.tokenPageUrl must be an https URL'],
    [{ ...credential, fields: [{ ...field, name: 'providerId' }] }, ".fields[0].name 'providerId' is reserved"],
    [{ ...credential, fields: {} }, '.fields must be an array of at most 16 fields'],
    [{ ...credential, tokenField: 3 }, ".tokenField '3' must name a required field"],
    [{ ...credential, tokenField: 'absent' }, ".tokenField 'absent' must name a required field"],
    [{ ...credential, fields: [{ ...field, required: false }] }, ".tokenField 'token' must name a required field"],
  ])('refuses invalid saved-credential form %j', (value, suffix) => {
    const reason = suffix.startsWith('.') ? `targets[0].credential${suffix}` : `targets[0].credential ${suffix}`;
    expect(parseDeployTargetsFile({ raw: file([{ ...host, credential: value }]) })).toEqual({ ok: false, reason });
  });

  it('preserves false flags, empty guidance, custom token names and boundary lengths', () => {
    const name = 'a'.repeat(64);
    const targetId = 'b'.repeat(64);
    const label = 'L'.repeat(100);
    const help = 'H'.repeat(500);
    const config = Array.from({ length: 16 }, (_, i) => ({ name: `field${i}`, label: 'Field' }));
    const tokenVars = ['A'.repeat(128), ...Array.from({ length: 15 }, (_, i) => `TOKEN_${i}`)];
    const fields = Object.fromEntries(config.map((field, i) => [field.name, `ENV_${i}`]));
    const descriptor = { id: targetId, label, module: './nested/host.mjs', config,
      projectName: { label: 'Project', help: '' }, env: { tokenVars, fields },
      credential: { vendorId: 'vendor', vendorLabel: 'Vendor', yieldsAccountLabel: false, help, userHelp: '',
        tokenField: name, tokenPageUrl: 'https://example.test/' + 'x'.repeat(479),
        fields: [{ name: 'account', label: 'Account', required: false, secret: false, help: '', userHelp: help },
          { name, label, required: true }] } };
    const { yieldsAccountLabel: _flag, ...expectedCredential } = descriptor.credential;
    expect(parseDeployTargetsFile({ raw: file([descriptor]) })).toEqual({ ok: true, descriptors: [{
      id: targetId, label, module: './nested/host.mjs', configFields: config.map(field => ({ ...field, required: false })),
      projectName: { label: 'Project', help: '' }, env: { tokenVars, fields }, credential: { ...expectedCredential,
        fields: [{ name: 'account', label: 'Account', required: false, help: '', userHelp: help }, { name, label, required: true }] },
    }] });
  });

  it('preserves token-only environment fallback without inventing a field map', () => {
    expect(parseDeployTargetsFile({ raw: file([{ ...host, env: { tokenVars: ['HOST_TOKEN'] } }]) }))
      .toEqual({ ok: true, descriptors: [{ ...host, configFields: [], env: { tokenVars: ['HOST_TOKEN'] } }] });
  });
});
