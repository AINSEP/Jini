import { describe, expect, it } from 'vitest';
import { isCatalogEnvName, isProviderKeySaved, listProviderKeys, providerKeyFields, searchProviderKeys, type RuntimeProviderKey } from '../provider-keys.js';

const single: RuntimeProviderKey = { providerId: 'groq', envName: 'GROQ_API_KEY', label: 'Groq', helpUrl: '' };
const cloud: RuntimeProviderKey = {
  providerId: 'cloud', envName: 'CLOUD_TOKEN', label: 'Cloud Groq Mirror', helpUrl: '',
  fields: [
    { envName: 'CLOUD_TOKEN', label: 'Token', secret: true, required: false },
    { envName: 'CLOUD_KEY_ID', label: 'Key ID', secret: true, required: false },
    { envName: 'CLOUD_REGION', label: 'Region', secret: false, required: false },
  ],
  requiredOneOf: [['CLOUD_TOKEN'], ['CLOUD_KEY_ID']],
};
const resource: RuntimeProviderKey = {
  providerId: 'res', envName: 'RES_API_KEY', label: 'Resource', helpUrl: '',
  fields: [{ envName: 'RES_NAME', label: 'Name', secret: false, required: true }, { envName: 'RES_API_KEY', label: 'API key', secret: true, required: true }],
};

describe('provider keys', () => {
  it('reads a single-key provider as one required secret', () => {
    expect(providerKeyFields({ provider: { ...single, alsoReadFrom: ['GROQ_KEY'] } }))
      .toEqual([{ envName: 'GROQ_API_KEY', label: 'API key', secret: true, required: true, alsoReadFrom: ['GROQ_KEY'] }]);
    expect(providerKeyFields({ provider: cloud })).toBe(cloud.fields);
  });

  it('searches by id or name, best match first, within the limit', () => {
    const providers = [cloud, resource, single];
    expect(searchProviderKeys({ providers, query: ' GROQ ' })).toEqual({ matches: [single, cloud], total: 2 });
    expect(searchProviderKeys({ providers, query: 'res' }, { limit: 1 }).matches).toEqual([resource]);
    expect(searchProviderKeys({ providers }, { limit: 1, offset: 1 })).toEqual({ matches: [resource], total: 3 });
    expect(searchProviderKeys({ providers, query: 'absent' }).total).toBe(0);
  });

  it.each([
    [single, [], false], [single, ['GROQ_API_KEY'], true],
    [resource, ['RES_API_KEY'], false], [resource, ['RES_API_KEY', 'RES_NAME'], true],
    [cloud, ['CLOUD_REGION'], false], [cloud, ['CLOUD_KEY_ID'], true],
  ] as const)('knows whether %o is saved with %o', (provider, names, saved) => {
    expect(isProviderKeySaved({ provider, savedNames: new Set(names) })).toBe(saved);
  });

  it('needs the primary value when nothing is marked required', () => {
    const loose: RuntimeProviderKey = { ...single, fields: [{ envName: 'GROQ_API_KEY', label: 'k', secret: true, required: false }] };
    expect(isProviderKeySaved({ provider: loose, savedNames: new Set(['GROQ_API_KEY']) })).toBe(true);
    expect(isProviderKeySaved({ provider: loose, savedNames: new Set() })).toBe(false);
  });

  it('lists a page with each provider’s saved state', () => {
    expect(listProviderKeys({ providers: [single, cloud], savedNames: new Set(['GROQ_API_KEY']) }, { query: 'groq' }))
      .toEqual({ providers: [{ ...single, saved: true }, { ...cloud, saved: false }], total: 2 });
    expect(listProviderKeys({ providers: [single], savedNames: new Set() }).total).toBe(1);
  });

  it.each(['GROQ_API_KEY', '302AI_API_KEY', 'AWS_REGION', 'AZURE_RESOURCE_NAME', 'DATABRICKS_HOST', 'ABLIT_KEY', 'CLARIFAI_PAT', 'OPENCODE_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK'])(
    'lets a catalog introduce %s', name => expect(isCatalogEnvName({ name })).toBe(true));

  it.each(['PATH', 'HOME', 'NODE_OPTIONS', 'NODE_AUTH_TOKEN', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'BASH_ENV', 'PYTHONPATH', 'GIT_SSH_COMMAND', 'DOCKER_HOST', 'OPENCODE_MODELS_URL', 'HTTPS_PROXY', 'lower_key', 'JINI_API_KEY'])(
    'never lets a catalog introduce %s', name => expect(isCatalogEnvName({ name })).toBe(false));
});
