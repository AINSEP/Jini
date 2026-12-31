import { describe, expect, it } from 'vitest';
import { createNativeAgentRuntime } from '../native-runtime.js';
import { createProviderEnvResolver, providerKeysFromCatalog, opencodeProviderKeyTables, OPENCODE_PROVIDER_KEYS } from '../provider-env.js';
import { PROVIDER_CATALOG_SNAPSHOT } from '../catalog/provider-snapshot.js';
import { isCatalogEnvName, providerKeyFields } from '@jini-ai/core/provider-keys';

const provider = (providerId: string) => OPENCODE_PROVIDER_KEYS.find(item => item.providerId === providerId)!;
const names = (providerId: string) => providerKeyFields({ provider: provider(providerId) }).map(field => field.envName);
const fake = 'fake-saved-value';

function resolver(rows: Record<string, string>, optional: Parameters<typeof createProviderEnvResolver>[1] = {}, keys: string[] = []) {
  return createProviderEnvResolver(
    { cliProviderKeys: { opencode: keys }, baseEnv: {}, loginShell: async () => ({}) },
    { savedKeys: async ({ names }) => Object.fromEntries(names.filter(name => name in rows).map(name => [name, rows[name]])), ...optional },
  );
}

describe('OpenCode provider catalog', () => {
  it('offers every provider of the shipped catalog, each with safe variable names', () => {
    expect(OPENCODE_PROVIDER_KEYS.map(item => item.providerId)).toEqual(Object.keys(PROVIDER_CATALOG_SNAPSHOT).sort());
    expect(OPENCODE_PROVIDER_KEYS.length).toBeGreaterThan(300);
    const unsafe = OPENCODE_PROVIDER_KEYS.flatMap(item => providerKeyFields({ provider: item })).filter(field => !isCatalogEnvName({ name: field.envName }));
    expect(unsafe).toEqual([]);
  });

  it('keeps the Google mapping in its single-key form', () => {
    expect(provider('google')).toEqual({
      providerId: 'google', envName: 'GOOGLE_GENERATIVE_AI_API_KEY', label: 'Google Gemini',
      helpUrl: 'https://aistudio.google.com/apikey', alsoReadFrom: ['GEMINI_API_KEY'],
    });
  });

  it('links the page that makes a key where one is known, and marks other addresses as docs', () => {
    expect(provider('openai')).toEqual({
      providerId: 'openai', envName: 'OPENAI_API_KEY', label: 'OpenAI', helpUrl: 'https://platform.openai.com/api-keys',
    });
    expect(provider('abacus')).toMatchObject({ helpUrl: 'https://abacus.ai/help/api', helpKind: 'docs' });
    const linked = ['anthropic', 'cohere', 'deepseek', 'groq', 'huggingface', 'mistral', 'openai', 'opencode', 'opencode-go', 'openrouter', 'togetherai', 'xai'];
    expect(linked.filter(id => provider(id).helpKind)).toEqual([]);
    // A provider given its own address here must keep reading the variable the catalog names.
    for (const id of linked) expect(names(id)).toEqual(PROVIDER_CATALOG_SNAPSHOT[id as keyof typeof PROVIDER_CATALOG_SNAPSHOT]?.env);
  });

  it('gives multi-value providers named fields, marking secrets and alternatives', () => {
    expect(names('azure')).toEqual(['AZURE_RESOURCE_NAME', 'AZURE_API_KEY']);
    expect(provider('azure').envName).toBe('AZURE_API_KEY');
    expect(providerKeyFields({ provider: provider('azure') }).map(field => field.secret)).toEqual([false, true]);
    expect(provider('amazon-bedrock').requiredOneOf).toEqual([['AWS_BEARER_TOKEN_BEDROCK'], ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']]);
  });

  it('covers every catalog name of a multi-value provider', () => {
    const uncovered = Object.entries(PROVIDER_CATALOG_SNAPSHOT).flatMap(([id, entry]) => {
      const covered = providerKeyFields({ provider: provider(id) }).flatMap(field => [field.envName, ...field.alsoReadFrom ?? []]);
      // GOOGLE_API_KEY is deliberately never mapped.
      return entry!.env!.filter(name => !covered.includes(name) && name !== 'GOOGLE_API_KEY').map(name => `${id}:${name}`);
    });
    expect(uncovered).toEqual([]);
  });

  it('drops names that steer process loading, and ids and links it cannot trust', () => {
    const keys = providerKeysFromCatalog({ catalog: {
      evil: { name: 'Evil\nProvider', env: ['PATH', 'NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES'], doc: 'javascript:alert(1)' },
      mixed: { name: '', env: ['PATH', 'MIXED_API_KEY'] },
      pair: { env: ['PAIR_HOST', 'PAIR_TOKEN'], doc: 'https://pair.invalid/docs' },
      'bad id': { env: ['BAD_API_KEY'] }, empty: {},
    } });
    expect(keys).toEqual([
      { providerId: 'mixed', envName: 'MIXED_API_KEY', label: 'mixed', helpUrl: '' },
      { providerId: 'pair', envName: 'PAIR_TOKEN', label: 'pair', helpUrl: 'https://pair.invalid/docs', helpKind: 'docs', fields: [
        { envName: 'PAIR_HOST', label: 'PAIR_HOST', secret: false, required: false },
        { envName: 'PAIR_TOKEN', label: 'PAIR_TOKEN', secret: true, required: false },
      ] },
    ]);
  });

  it('passes saved plain settings to the agent, and only the saved ones', async () => {
    const rows = { AZURE_RESOURCE_NAME: 'my-resource', AZURE_API_KEY: fake, AWS_REGION: 'eu-west-1', AWS_BEARER_TOKEN_BEDROCK: fake, CLARIFAI_PAT: fake };
    expect((await resolver(rows).credentialEnv({ agentId: 'opencode' }, { strict: true })).env).toEqual(rows);
  });

  it('passes a saved value under the name the loader reads', async () => {
    const { env } = await resolver({ GOOGLE_CLOUD_PROJECT: 'p' }).credentialEnv({ agentId: 'opencode' });
    expect(env).toEqual({ GOOGLE_CLOUD_PROJECT: 'p' });
  });

  it('never passes a saved process-loading name, even from a host table', async () => {
    const providerKeys = { opencode: [{ providerId: 'x', envName: 'NODE_OPTIONS', label: 'X', helpUrl: '' }, { providerId: 'y', envName: 'PATH', label: 'Y', helpUrl: '' }] };
    const result = await resolver({ NODE_OPTIONS: '--require=x', PATH: '/x' }, { providerKeys }).credentialEnv({ agentId: 'opencode' });
    expect(result.env).toEqual({});
    expect(result.diagnostics.map(item => item.code)).toEqual(['PROVIDER_ENV_NAME_NOT_ALLOWED', 'PROVIDER_ENV_NAME_NOT_ALLOWED']);
  });

  it('reports an unreadable store once, not once per provider', async () => {
    const savedKeys = async () => { throw new Error('locked'); };
    const none = await resolver({}, { savedKeys }).credentialEnv({ agentId: 'opencode' });
    expect(none.diagnostics).toEqual([expect.objectContaining({ code: 'PROVIDER_ENV_SAVED_KEY_UNREADABLE', name: null })]);
    const opted = await resolver({}, { savedKeys }, ['GROQ_API_KEY']).credentialEnv({ agentId: 'opencode' });
    expect(opted.diagnostics).toEqual([expect.objectContaining({ code: 'PROVIDER_ENV_SAVED_KEY_UNREADABLE', name: 'GROQ_API_KEY' })]);
  });

  it('takes a fresher catalog through the native runtime', async () => {
    const providerKeys = opencodeProviderKeyTables({ catalog: { brandnew: { name: 'Brand New', env: ['BRANDNEW_API_KEY'] } } });
    const runtime = createNativeAgentRuntime({ env: {} }, { providerEnv: {
      cliProviderKeys: {}, loginShell: null, providerKeys, savedKeys: async () => ({ BRANDNEW_API_KEY: fake }),
    } });
    expect((await runtime.providerEnv!.credentialEnv({ agentId: 'opencode-acp' })).env).toEqual({ BRANDNEW_API_KEY: fake });
  });
});
