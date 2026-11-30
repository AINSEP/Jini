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

describe('descriptor boundary refusals', () => {
  const host = { id: 'host', label: 'Host', module: 'host.mjs' };
  const credential = { vendorId: 'vendor', fields: [{ name: 'token', label: 'Token', required: true }] };
  const field = { name: 'region', label: 'Region' };

  it.each([
    [null, 'must be an object'],
    [{ ...host, id: 12 }, '.id must be a lowercase hyphenated id'],
    [{ ...host, id: 'a'.repeat(65) }, '.id must be a lowercase hyphenated id'],
    [{ ...host, label: 'x'.repeat(101) }, '.label must be a non-empty string'],
    [{ ...host, module: 12 }, '.module must be a relative path ending in .mjs'],
    [{ ...host, module: 'host.js' }, '.module must be a relative path ending in .mjs'],
    [{ ...host, projectName: null }, '.projectName.label must be a non-empty string'],
    [{ ...host, projectName: { label: 'Project', help: 12 } }, '.projectName.help must be a string of at most 500 characters'],
    [{ ...host, projectName: { label: 'Project', help: 'x'.repeat(501) } }, '.projectName.help must be a string of at most 500 characters'],
    [{ ...host, credential: null }, '.credential must be an object'],
    [{ ...host, credential: { ...credential, vendorId: 'Bad' } }, '.credential.vendorId must be a lowercase hyphenated id'],
    [{ ...host, credential: { ...credential, vendorLabel: '' } }, '.credential.vendorLabel must be a non-empty string'],
    [{ ...host, credential: { ...credential, tokenPageUrl: 12 } }, '.credential.tokenPageUrl must be an https URL'],
    [{ ...host, credential: { ...credential, tokenPageUrl: `https://host.test/${'x'.repeat(501)}` } }, '.credential.tokenPageUrl must be an https URL'],
    [{ ...host, credential: { ...credential, tokenPageUrl: 'http://host.test' } }, '.credential.tokenPageUrl must be an https URL'],
    [{ ...host, credential: { ...credential, fields: null } }, '.credential.fields must be an array of at most 16 fields'],
    [{ ...host, credential: { ...credential, tokenField: 12 } }, ".credential.tokenField '12' must name a required field"],
    [{ ...host, credential: { ...credential, tokenField: 'region', fields: [...credential.fields, field] } }, ".credential.tokenField 'region' must name a required field"],
    [{ ...host, config: {} }, '.config must be an array of at most 16 fields'],
    [{ ...host, config: Array.from({ length: 17 }, (_, i) => ({ ...field, name: `region${i}` })) }, '.config must be an array of at most 16 fields'],
    [{ ...host, config: [null] }, '.config[0] must be an object'],
    [{ ...host, config: [{ ...field, name: 12 }] }, '.config[0].name must be a camelCase identifier'],
    [{ ...host, config: [{ ...field, name: 'bad-name' }] }, '.config[0].name must be a camelCase identifier'],
    [{ ...host, config: [{ ...field, name: 'target' }] }, ".config[0].name 'target' is reserved"],
    [{ ...host, config: [{ ...field, label: ' ' }] }, '.config[0].label must be a non-empty string'],
    [{ ...host, config: [{ ...field, required: 1 }] }, '.config[0].required must be a boolean'],
    [{ ...host, config: [{ ...field, secret: 1 }] }, '.config[0].secret must be a boolean'],
    [{ ...host, config: [field, field] }, ".config[1].name 'region' is declared twice"],
    [{ ...host, config: [{ ...field, help: 12 }] }, '.config[0].help must be a string of at most 500 characters'],
    [{ ...host, config: [{ ...field, help: 'x'.repeat(501) }] }, '.config[0].help must be a string of at most 500 characters'],
    [{ ...host, config: [{ ...field, userHelp: 12 }] }, '.config[0].userHelp must be a string of at most 500 characters'],
    [{ ...host, env: null }, '.env must be an object'],
    [{ ...host, env: { tokenVars: ['HOST_TOKEN'], fields: { region: 12 } } }, '.env.fields must map field names to env var names'],
  ] as const)('rejects %j with its own field-specific cause', (entry, suffix) => {
    const separator = suffix.startsWith('.') ? '' : ' ';
    expect(parseDeployTargetsFile({ raw: file([entry]) })).toEqual({ ok: false, reason: `targets[0]${separator}${suffix}` });
  });

  it('preserves optional guidance, false flags, bounded fields and token-only environment fallbacks', () => {
    const fields = Array.from({ length: 16 }, (_, index) => ({ name: `region${index}`, label: 'R'.repeat(100), required: false, secret: false, help: '', userHelp: 'x'.repeat(500) }));
    const entry = { ...host, id: 'h'.repeat(64), projectName: { label: 'Project', help: '' }, config: fields,
      env: { tokenVars: ['HOST_TOKEN'] }, credential: { ...credential, vendorLabel: 'Vendor', yieldsAccountLabel: false, help: '', userHelp: 'Use a key' } };
    expect(parseDeployTargetsFile({ raw: file([entry]) })).toEqual({ ok: true, descriptors: [{
      id: 'h'.repeat(64), label: 'Host', module: 'host.mjs', projectName: { label: 'Project', help: '' },
      configFields: fields.map(({ secret: _secret, ...rest }) => rest), env: { tokenVars: ['HOST_TOKEN'] },
      credential: { ...credential, tokenField: 'token', vendorLabel: 'Vendor', help: '', userHelp: 'Use a key' },
    }] });
  });

  it.each([null, [], 12])('rejects a non-object document %j before reading its schema', value => {
    expect(parseDeployTargetsFile({ raw: JSON.stringify(value) })).toEqual({ ok: false, reason: 'schemaVersion must be 1' });
  });

  it('requires an array even for an otherwise supported schema', () => {
    expect(parseDeployTargetsFile({ raw: JSON.stringify({ schemaVersion: 1, targets: {} }) })).toEqual({ ok: false, reason: 'targets must be an array' });
  });
});
